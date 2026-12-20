# Incident simulation runbook (Assessment 15)

Each scenario has five parts: how to reproduce it, what to inspect (logs and data), the root cause it simulates, the fix that is in the code, the regression test, and how recurrence is prevented. All data is synthetic.

General tools:
- **Request id:** every API response has an `x-request-id` header, and errors include `error.requestId`. API logs are JSON lines, so search them with `requestId`.
- **Audit trail:** UI page *Audit trail* (admin), or `GET /api/v1/orgs/:orgId/audit-logs`, or SQL on `audit_logs` (append-only, enforced by triggers).
- **Claim timeline:** the claim page shows the audit entries for that claim.
- **Metrics:** `GET /metrics` (Prometheus): `http_requests_total`, `http_request_duration_seconds`, `version_conflicts_total`, job counters. Alert rules are in `infra/alerts.yml`.
- **Failed jobs:** `GET /api/v1/admin/failed-jobs` with replay (platform admin).

---

## 1. Duplicate settlement

| | |
|---|---|
| Symptom | Finance reports that a claim "was paid twice", or two settlement requests were sent (double click, retry after timeout, two people at once). |
| Reproduce | `cd api && npx vitest run test/capstone.test.ts -t "never paid twice"`. Manual: in Postman (folder *Capstone*), send *Settle approved claim* twice with the same key, then once with a new key. |
| Inspect | `SELECT claim_id, count(*) FROM payments WHERE kind='settlement' AND status<>'failed' GROUP BY 1 HAVING count(*)>1;` (must return 0 rows). `SELECT action,outcome,request_id,created_at FROM audit_logs WHERE resource_type='claim' AND resource_id='<id>' ORDER BY id;` Check the `idempotency_keys` row for the key and look for the `idempotent-replayed: true` response header. |
| Root cause simulated | Concurrent requests read `approved` before either one commits. Or a retry is sent after a provider timeout. |
| Fix in code | Row lock + reserve a `pending` payment before calling the provider. Mandatory `Idempotency-Key` with stored-response replay. The provider is called with the payment's idempotency key. Only transient errors are retried. Partial unique index `payments_one_settlement_uq`. Webhook dedupe. |
| Regression tests | capstone: "10 concurrent settlements with DIFFERENT keys…", "same Idempotency-Key replay…", "a transient provider timeout is retried with the same provider key: charged once", "provider outage…", "the database refuses a second live settlement payment"; platform: "accepts a valid signature once… ignores the duplicate delivery". |
| Prevention | Two independent layers (code + database). CODEOWNERS review on claims code and migrations. The controlled-failure drill is in [CAPSTONE.md](CAPSTONE.md). |

## 2. Incorrect premium

| | |
|---|---|
| Symptom | A customer or agent says a premium is wrong, or premiums changed after a release. |
| Reproduce | `cd analytics-py && pytest -q tests/test_engine.py`. Recompute one quote: `python -m analytics_core.cli sample_data/quote_examples.json`, or `POST /v1/engine/quote` with the stored inputs. |
| Inspect | `SELECT premium, breakdown, rule_version, risk, sum_insured, term_months FROM quotes WHERE id='<id>';` The breakdown lists every factor that was applied. Compare it with the rule table in [BUSINESS_RULES.md](BUSINESS_RULES.md). Audit: `quote.create` metadata stores `{decision, ruleVersion, premium}`. |
| Root cause simulated | (a) A released rule table was edited in place. (b) Float rounding. (c) The UI or API calculated a premium itself. |
| Fix in code | Only the Python engine prices. It uses `Decimal` with ROUND_HALF_UP applied once. Rule versions are explicit (`v1`, `v2`); a rule change adds a new version and never edits an old one. Each quote stores its `rule_version` and breakdown, so old quotes can be re-derived. |
| Regression tests | `test_base_motor_premium_hand_computed`, `test_factors_multiply_in_decimal_and_round_half_up`, `test_rule_versions_are_explicit_and_independent`, `test_short_term_and_minimum_premium`, `test_age_boundaries`, `test_sample_input_output_examples`; benchmark `python benchmark.py 100000` checks invariants on 100,000 random quotes. |
| Prevention | CODEOWNERS on `analytics-py/analytics_core/rating.py` and `rules/`. The PR template asks "rule change = new version + golden tests". CI runs the engine tests on every PR. |

## 3. Missing evidence

| | |
|---|---|
| Symptom | A claim is stuck, or was reviewed without the required documents. |
| Reproduce | `cd api && npx vitest run test/claims.test.ts -t "missing evidence"`. Demo data: claim in status `incomplete` (log in as `claims@insurecore.test`). |
| Inspect | Claim page → *Evidence documents* shows "Missing: …". SQL: `SELECT required_docs FROM policy_coverages WHERE policy_id=… AND code=…;` versus `SELECT doc_type FROM claim_documents WHERE claim_id=… AND deleted_at IS NULL;` Outbox: `SELECT template, channel, created_at FROM message_outbox WHERE dedupe_key LIKE 'claim:<id>:%';` |
| Root cause simulated | Required documents were not enforced, or the claimant was never told what was missing. |
| Fix in code | Required documents are snapshotted per policy coverage. Assignment checks completeness and moves the claim to `incomplete`, then notifies the claimant (mock email + SMS, deduplicated). Uploading the missing document returns the claim to `submitted`. A decision is impossible without review (state machine trigger). |
| Regression tests | claims: "missing evidence -> incomplete; uploading it returns the claim to the queue", "rejects spoofed file types and oversize payloads", "the DB trigger blocks illegal transitions even if application code is bypassed". |
| Prevention | The state machine is enforced in the database, not only in code. The UI shows missing documents clearly. |

## 4. Unauthorized document access

| | |
|---|---|
| Symptom | Someone who should not see a claim's evidence (an agent, an underwriter, another policyholder, another tenant) tries to open it. |
| Reproduce | `cd api && npx vitest run test/security.test.ts -t "document permissions"`. Manual: log in as `agent@insurecore.test` and call `GET /api/v1/orgs/:orgId/documents/:docId/content` → `403`. As `holder2@insurecore.test` (not their claim) → `404`. Both are audited as denied. |
| Inspect | `SELECT actor_id, action, outcome, metadata, created_at FROM audit_logs WHERE action LIKE 'claim.document.%' ORDER BY id DESC LIMIT 20;` (both allowed and denied reads are recorded). |
| Root cause simulated | Public or guessable file URLs, or authorization done only in the UI. |
| Fix in code | No public URLs. Files are stored privately (`object_blobs`, or a private S3 bucket). Every read goes through the API: role check (`DOC_ROLES`) + record scope (own claim for policyholders) + tenant check, with `Cache-Control: no-store`. Denied reads are audited. Soft-deleted documents return 404. |
| Regression tests | security: "claimant, claims officer, finance and admin can open evidence; agent and underwriter cannot (denials audited)", "another policyholder cannot open the document; deleted documents are gone; only the uploader can delete", tenant isolation tests. |
| Prevention | Server-side checks on every read. Security tests in CI. Alert rule `DocumentAccessDeniedSpike` (`infra/alerts.yml`). |

## 5. Failed claim workflow (dependency outage)

| | |
|---|---|
| Symptom | A settlement fails halfway, or notifications are not sent, or a quote cannot be priced. |
| Reproduce | Payment provider down: `npx vitest run test/capstone.test.ts -t "provider outage"`. Rating engine down: `npx vitest run test/insurance.test.ts -t "engine outage"`. Redis down: `npx vitest run test/jobs.test.ts -t "Redis outage"`. |
| Inspect | Payments: `SELECT id, status, provider_ref, updated_at FROM payments WHERE claim_id='<id>';` (`failed` or `pending`). Claim status should still be `approved`. Jobs: `SELECT * FROM failed_jobs WHERE replayed_at IS NULL;` Logs: search `requestId` for `PAYMENT_PROVIDER_UNAVAILABLE` / `ANALYTICS_UNAVAILABLE`. `/ready` shows dependency health. |
| Root cause simulated | A dependency timed out or was unreachable, and a blind retry could pay twice or leave the claim in a half-state. |
| Fix in code | Settlement has 3 steps (reserve → call provider → record). On failure the payment is marked `failed`, the claim stays `approved`, and a retry with the same key is safe. The engine call has a 5 s timeout and 2 attempts (quotes are read-only, so retrying is safe), then a safe 503 with nothing stored. The queue works without Redis (sweeper re-enqueues), and failed jobs go to a ledger that can be replayed. |
| Regression tests | capstone: "provider outage: payment marked failed, claim stays approved, retry with the same key succeeds without duplicates"; insurance: "engine outage gives a safe 503 and stores nothing"; jobs: "retries, records the final failure, then replay delivers it after the outage ends", "API writes still succeed when the queue is unreachable…". |
| Prevention | Idempotent design for every money-moving step. Timeouts on every outbound call. Readiness checks and alert rules `ApiErrorRateHigh` and `PaymentProviderFailing`. |
