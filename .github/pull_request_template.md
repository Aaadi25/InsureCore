## What & why
<!-- What changed and why. -->

Closes #<!-- issue number: every change must trace to an issue -->

## Type
- [ ] Feature  - [ ] Fix  - [ ] Rating / eligibility rule change  - [ ] Migration  - [ ] Docs / CI

## How it was tested
- [ ] Unit/integration tests added or updated (success path, invalid input, authorization, failure path)
- [ ] Tenant isolation and authorization considered (other org → 404, forbidden role → 403)

## Rating / eligibility rule changes (fill in if this PR touches `rules/`, `rating.py`, `eligibility.*`)
- [ ] Added a NEW rule version; no released version was edited
- [ ] Golden cases updated (`rules/golden_claims.json` and/or `analytics-py/sample_data/quote_examples.json`), passing in both TypeScript and Python
- [ ] Business owner sign-off recorded in this PR; `docs/BUSINESS_RULES.md` updated

## Migration checklist (fill in if this PR adds a file in `api/migrations/`)
- [ ] Additive and backwards compatible, or the rollback plan is described below
- [ ] New constraints/indexes considered for the money path (no double approval / payment)
- [ ] ER diagram regenerated (`python3 infra/gen_er.py`)

## Capstone guard
- [ ] This PR does not weaken claim locking, Idempotency-Key handling or the payment/decision unique constraints (or explains why)

## Checklist
- [ ] No secrets / `.env` committed; new env vars added to `.env.example`
- [ ] OpenAPI (`api/openapi.yaml`) and Postman (`python3 infra/gen_postman.py`) updated if the API changed
