# Capstone: a claim must never be approved or paid twice, and eligibility must be checked

> "A claim must not be approved or paid twice. Policy eligibility must be checked against effective dates, coverage, exclusions, and documented business rules."

## 1. How it is enforced

| Risk | Guard (first layer: service) | Guard (second layer: database) | Regression tests (`api/test/capstone.test.ts` unless noted) |
|---|---|---|---|
| Two officers approve at the same time | `SELECT … FOR UPDATE` on the claim, plus the client must send the claim `version` it saw (stale version gives `409 VERSION_CONFLICT`) | `claim_decisions UNIQUE(claim_id, stage)`, and the `enforce_claim_transition` trigger refuses `approved → approved` | "10 concurrent approvals (two officers, same version): exactly one succeeds, one decision row, one audit entry"; "the database itself refuses a second decision for the same stage" |
| Approving a claim that is already approved | status check gives `409 ALREADY_DECIDED` | same constraints | "approving an already-approved claim later (new version) is refused with ALREADY_DECIDED" |
| Double click / network retry of the decision | `Idempotency-Key` middleware stores the first response. The same key and body replay it (`idempotent-replayed: true`), the same key with a different body gives `422`, and a request still in flight gives `409` | `idempotency_keys` primary key | "a replayed decision request with the same Idempotency-Key returns the stored result without re-executing" |
| Two settlements at once (different keys) | lock the claim, then reserve a `pending` payment before calling the provider. A different key while a payment is live gives `409 SETTLEMENT_IN_PROGRESS` | partial unique index `payments_one_settlement_uq` (one non-failed settlement payment per claim) | "10 concurrent settlements with DIFFERENT keys: one payment, one provider charge, claim settled once"; "the database refuses a second live settlement payment" |
| Retry after a provider timeout | the provider is called with the payment's own idempotency key, so it charges once. Only transient errors are retried (2 attempts); declines are never retried | — | "a transient provider timeout is retried with the same provider key: charged once"; "provider outage: payment marked failed, claim stays approved, retry with the same key succeeds without duplicates"; "a declined payment never settles the claim" |
| Wrong person pays | `settlement:pay` is held only by `finance_officer`. `Idempotency-Key` is mandatory. The claim must be `approved` | trigger: only `approved → settled` | "access rules: only finance can pay, an Idempotency-Key is mandatory, unapproved claims cannot be paid" |
| Payment webhook delivered twice | HMAC signature + timestamp window, dedupe on event id, final states are never overwritten | `webhook_events` unique event id | `platform.test.ts`: "accepts a valid signature once, resolves the pending payment, ignores the duplicate delivery" |
| Eligibility: dates, coverage, exclusions, rules | `checkEligibility` runs at **submit and again at decision**. Reasons: `POLICY_CANCELLED`, `BEFORE_EFFECTIVE_DATE`, `AFTER_EXPIRY` (expiry day not covered), `FUTURE_INCIDENT`, `LATE_REPORTING` (> 90 days), `COVERAGE_NOT_ON_POLICY`, `EXCLUDED_CAUSE`, `BELOW_DEDUCTIBLE`. Payout ≤ assessed − deductible and ≤ remaining coverage limit | `CHECK` constraints on dates and amounts. Coverage terms are snapshotted per policy | "a policy cancelled after submission cannot have the claim approved"; "approvals across claims cannot exceed the coverage limit"; `claims.test.ts`: coverage boundaries, exclusions/deductible/future/late, golden cases |
| Same rules in TypeScript and Python | the shared golden file `rules/golden_claims.json` is run by both `api/test/claims.test.ts` and `analytics-py/tests/test_engine.py` | — | `test_golden_eligibility_matches_typescript`, `test_golden_payout_matches_typescript` |

The documented business rules are in [BUSINESS_RULES.md](BUSINESS_RULES.md).

## 2. Controlled failure: reproduce → inspect → root cause → fix → regression test

This was run for real in the sandbox on 2026-12-20, so the evaluator can repeat it.

**Inject the failure.** In `api/src/modules/insurance/claims.service.ts`, inside `settle()`, change `loadClaim(a, id, c, true)` to `loadClaim(a, id, c, false)` (removes the row lock). Then disable the `SETTLEMENT_IN_PROGRESS` check (`if (false && open && …)`). This simulates a refactor that drops the concurrency guard.

**Reproduce.**
```
cd api
npx vitest run test/capstone.test.ts
```
Observed result:
```
× 10 concurrent settlements with DIFFERENT keys: one payment, one provider charge, claim settled once
AssertionError: expected false to be true
Tests  1 failed | 13 passed (14)
```
(The code was then restored and the full file passed again.)

**Inspect logs and data.** A diagnostic line added to the test during the drill printed:
```
statuses 500,201,500,500,500,500,500,409,409,409
codes    INTERNAL_ERROR x6, ALREADY_SETTLED x3
payments 1   provider calls 1
```
- The API logs are JSON lines with a `requestId`. Each of the six 500 responses carries a request id that leads to its logged error. Clients only see `INTERNAL_ERROR`, with no stack trace.
- Data checks:
  ```sql
  SELECT claim_id, count(*) FROM payments WHERE kind='settlement' AND status<>'failed' GROUP BY 1 HAVING count(*)>1;  -- 0 rows
  SELECT action, outcome, count(*) FROM audit_logs WHERE resource_id='<claim id>' GROUP BY 1,2;
  ```

**Root cause.** Without the row lock, the concurrent transactions all read `status = approved` and all tried to insert a settlement payment. The database index `payments_one_settlement_uq` (the second layer) still let only **one** payment through, and the provider was called once, so no money was paid twice. But six requests failed with an unhandled unique violation (HTTP 500) instead of a clean `409`. The assertion "every other response is 409" caught it.

**Fix.** Restore the `FOR UPDATE` lock and the in-progress check (the shipped code). The duplicate attempts then queue on the lock, see the live payment, and return `409 SETTLEMENT_IN_PROGRESS` / `ALREADY_SETTLED`.

**Regression test.** The same test now passes (14/14). It runs in CI on every pull request (`api` job → `npm test`).

**Preventing recurrence.**
- Two independent layers. Even if code review misses a dropped lock, the partial unique index still stops a second payment.
- `CODEOWNERS` requires review for `api/src/modules/insurance/`, `api/src/domain/`, `api/migrations/`, `rules/` and `analytics-py/analytics_core/rating.py`.
- The PR template has a capstone checklist item.
- The concurrency tests use real Postgres in CI, not mocks.

## 3. Other edge cases an evaluator can try live

| Try this | Expected |
|---|---|
| Submit a claim with an incident date equal to the policy expiry date | `422 NOT_ELIGIBLE` with reason `AFTER_EXPIRY` (expiry day is not covered) |
| Submit the same policy + coverage + incident date twice | `409 DUPLICATE_CLAIM` |
| Approve more than assessed amount − deductible | `422 EXCEEDS_PAYABLE` with `maxPayable` |
| Cancel the policy (SQL) after submission, then approve | `422 NOT_ELIGIBLE` `POLICY_CANCELLED` |
| Send the settlement twice in Postman with the same `Idempotency-Key` | second response identical, header `idempotent-replayed: true` |
| Settle a claim for 13.13 (sandbox decline amount) | claim stays `approved`, payment `failed`, can retry |
| A claims officer calls `POST /settlement` | `403` |
| A user of tenant B requests a tenant A claim id | `404` |
