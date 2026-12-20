# InsureCore business rules (documented, versioned, tested)

All products, people and amounts are **synthetic**. The rules below are what the code enforces. Each one names where it lives and which tests cover it. Changing a rule follows [GOVERNANCE.md](GOVERNANCE.md): add a new rule version, update the golden cases, and get CODEOWNERS review.

## 1. Premium rating (Python engine, `analytics-py/analytics_core/rating.py`)

The Python engine is the only place premiums are calculated. Express calls `POST /v1/engine/quote` and stores the premium, the breakdown and the `rule_version` on the quote.

| Rule | v1 | v2 |
|---|---|---|
| Base rate per 1,000 of sum insured | motor 25.00, home 1.80, health 35.00, travel 4.00 | motor **27.00** (raised after loss review), others unchanged |
| Age band factor | 18–24: ×1.40, 25–64: ×1.00, 65–75: ×1.25 | same |
| Under 18 | declined | same |
| Over 75 | referred to an underwriter (factor 1.25 applied) | same |
| Motor | vehicle older than 10 years ×1.15; more than 20,000 km/year ×1.10 | same |
| Home | wood construction ×1.30; flood zone ×1.50 | same |
| Health | smoker ×1.60 | same |
| Travel | destination risk low ×1.00, medium ×1.30, high ×1.80 | same |
| Prior approved claims | +10% per claim; 3 or more claims → referred | same |
| Term | 12 months ×1.00; 6 months ×0.55 | same |
| Minimum premium | 50.00 | same |
| Automatic limit | sum insured above 2,000,000 → referred | same |
| Rounding | `Decimal`, ROUND_HALF_UP to 0.01, applied once at the end | same |

A referred quote cannot be issued until an underwriter accepts it (`POST /quotes/:id/underwrite`, reason required, audited). The engine never declines a referral by itself.

Tests: `analytics-py/tests/test_engine.py` (hand-computed premiums, factor order, rule versions independent, age boundaries, referral rules, safe errors, sample input/output in `sample_data/quote_examples.json`), and `api/test/insurance.test.ts` (engine outage gives 503 and stores nothing).

## 2. Policy lifecycle (`api/src/modules/insurance/policies.routes.ts`)

- A quote is valid for 30 days and can be issued **once** (`policies.quote_id UNIQUE` + row lock).
- Identity verification (mock KYC) must pass before issue.
- The effective date must be between today and 60 days ahead.
- When a policy is issued, its coverage terms are **copied** onto the policy (`policy_coverages`): limit = sum insured × limit ratio, plus deductible, exclusions and required documents. Later product edits do not change existing policies.
- Renewal: allowed from 60 days before to 30 days after expiry, only once per policy (`renewed_from UNIQUE`). It is re-rated by the engine and must not be referred.
- Endorsements: change of sum insured or address. The premium delta is pro-rata, calculated in exact `NUMERIC`: premium × (new/old − 1) × remaining days / total days. An underwriter must approve, and **the requester can never approve their own change** (`CHECK decided_by <> requested_by`). On approval, limits are rescaled and a positive delta creates a premium.
- Expiry: a nightly job marks lapsed policies expired. Coverage ends at the start of `effective_to`.

## 3. Claim eligibility (`api/src/domain/eligibility.ts`, mirrored in `analytics-py/analytics_core/eligibility.py`)

Checked when the claim is **submitted** and checked **again at decision time**.

| Reason code | Rule |
|---|---|
| `POLICY_CANCELLED` | the policy is cancelled |
| `BEFORE_EFFECTIVE_DATE` | incident date < effective_from |
| `AFTER_EXPIRY` | incident date ≥ effective_to (the expiry day is not covered) |
| `FUTURE_INCIDENT` | incident date after the report date |
| `LATE_REPORTING` | reported more than 90 days after the incident |
| `COVERAGE_NOT_ON_POLICY` | the coverage code is not on this policy |
| `EXCLUDED_CAUSE` | the cause is in the coverage's exclusions (demo data: `racing`, `drunk_driving`, `unlocked_vehicle`, `arson_by_insured`, `cosmetic`) |
| `BELOW_DEDUCTIBLE` | amount claimed ≤ deductible |

**Duplicate claims:** one live claim per policy + coverage + incident date (partial unique index `claims_duplicate_uq`; withdrawn claims do not count).

## 4. Claim workflow (`api/src/modules/insurance/claims.service.ts`, trigger `enforce_claim_transition`)

```
submitted ──assign──> under_review ──decide──> approved ──settle──> settled
    │  (documents missing)        │                 ▲
    └──> incomplete ──upload──> submitted           │
                                └──decide──> rejected ──appeal (once, ≤30 days)──> appealed ──decide (different officer)──┘
submitted / incomplete ──> withdrawn
```

- **Completeness:** each coverage lists its required documents. When review starts, a claim with missing documents becomes `incomplete`, and the claimant is told what is missing (mock email + SMS). Uploading the missing documents puts it back to `submitted` automatically.
- **Assessment:** only the assigned claims officer can assess. A decision needs at least one assessment.
- **Payout:** approved amount ≤ assessed amount − deductible, and ≤ remaining coverage limit (the limit minus amounts already approved on other claims under the same policy coverage). Otherwise `422 EXCEEDS_PAYABLE` with `maxPayable`.
- **Appeal:** only the claimant, only once, within 30 days of the rejection. The appeal decision must be made by a different officer from the one who rejected (four-eyes).
- **Settlement:** finance officers only. Needs an `Idempotency-Key`. Pays at most once (see [CAPSTONE.md](CAPSTONE.md)).

Shared golden cases: `rules/golden_claims.json` (8 eligibility + 4 payout cases), run by both TypeScript and Python tests.

## 5. Evidence documents

PDF, PNG, JPEG or plain text, up to 2 MB, type checked by magic bytes (not by the file name), with a SHA-256 stored. Only the claimant, claims officers, finance officers and admins can open them. Agents, underwriters and other policyholders cannot. Every read and every denied read is audited. Only the uploader can delete a document (soft delete); a deleted document can no longer be opened.
