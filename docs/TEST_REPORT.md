# Test execution report

**Full CI command list, run once before packaging** on 2026-12-20, in the build sandbox. The commands are the same ones `.github/workflows/ci.yml` runs: fresh `npm ci`, a fresh PostgreSQL 16 database `app_test`, Redis 7, and the CI env (`JWT_ACCESS_SECRET`, `WEBHOOK_SIGNING_SECRET`, `S3_ENDPOINT` as in ci.yml; `METRICS_TOKEN` unset).

| Job | Command | Result |
|---|---|---|
| api | `npm ci` | passed |
| api | `npm run typecheck` | passed (0 errors) |
| api | `npm run migrate` | passed: applied 001_init, 002_jobs_webhooks_workflow, 003_ai, 004_insurance |
| api | `npm test` | **10 files, 103 tests passed**, 0 failed (20.3 s) |
| api | `npm run ai:eval` | 1 file, 1 test passed (retrieval/grounding golden set v2.0.0) |
| web | `npm ci` | passed |
| web | `npm run typecheck` | passed |
| web | `npm run lint` | passed: "No ESLint warnings or errors" |
| web | `npm test` | **3 files, 32 tests passed**, 0 failed |
| web | `npm run build` | passed ("Compiled successfully", 23 routes incl. API/BFF routes) |
| analytics | `pip install -r requirements.txt` (fresh venv) | passed |
| analytics | `ruff check .` | passed: "All checks passed!" |
| analytics | `pytest -q` | **47 passed**, 0 failed (1 deprecation warning from Starlette's test client) |
| docker-build | `docker build ./api`, `./web`, `./analytics-py` | **Not run to completion in the sandbox.** Base images pulled, but the sandbox network blocks the Alpine package CDN (`apk add`) and TLS for pip inside the build. These steps run in the GitHub Actions `docker-build` job, which has normal internet access. Check the first CI run after you push (screenshot `docs/screenshots/ci.png`). |
| advisory | `npm audit`, `pip-audit` | Not run locally (advisory, `continue-on-error` in CI) |

Totals: **182 automated tests passed** in the run above (103 API + 1 AI eval + 32 web + 47 Python), 0 failed.

## What the suites cover

| Suite | Files | Focus |
|---|---|---|
| API (vitest + supertest, real Postgres) | `capstone.test.ts` | never approved twice (10 concurrent approvals, stale version, DB unique, idempotent replay), never paid twice (10 concurrent settlements, key replay, provider timeout/outage/decline, DB partial unique, access rules), eligibility at decision time, remaining limit |
| | `claims.test.ts` | golden eligibility/payout cases shared with Python, submission, duplicates, coverage boundaries (first day covered, expiry day not), exclusions/deductible/future/late, validation, completeness → incomplete → resubmit, spoofed/oversize files, payout cap, appeal four-eyes, DB trigger |
| | `insurance.test.ts` | quotes via the engine, risk validation, referrals + underwriter, engine outage, issue once (concurrent), KYC, effective dates, endorsements (pro-rata, maker-checker), renewal window, premium payment idempotency |
| | `security.test.ts` | tenant isolation, record-level scope, document permissions (denials audited), masking, append-only audit, safe errors |
| | `platform.test.ts` | signed webhook (valid once, duplicates, bad/stale signatures), platform admin limits, metrics/health/readiness, realtime event scoping, invitations |
| | `jobs.test.ts` | exactly-once notification delivery, retries + dead-letter + replay, Redis outage, premium reminders, policy expiry |
| | `auth.test.ts`, `ai.test.ts`, `ai-eval.test.ts`, `openapi.test.ts` | auth/session, AI assistant governance (retrieval never returns other tenants', unauthorized or deleted content; human approval for writes), spec validity, every documented route exists |
| Web (vitest + Testing Library) | `ui.test.tsx`, `assistant.test.tsx`, `bff.test.ts` | login validation + open-redirect guard, role navigation, claim actions per role/status, eligibility messages, settlement retry reuses the same Idempotency-Key, missing-document UI, API client errors, assistant streaming/sources/errors, BFF cookie + CSRF origin checks |
| Python (pytest) | `test_engine.py`, `test_claims_analytics.py`, `test_service.py` | hand-computed premiums, Decimal rounding, rule versions, age/term/minimum, referrals, safe errors, golden cases shared with TypeScript, analytics volumes/processing/anomalies/risk, service auth and validation |

## Other real runs (evidence)

| Check | Result |
|---|---|
| Rating benchmark `python benchmark.py 100000` | 100,000 quotes in 0.63 s (157,901/s), 0 invariant violations. 100,000 claims analysed in 0.58 s, approved total matches the independent sum (True). |
| Express → real FastAPI engine (not the test stub) | Quote created through `POST /quotes` with the premium from the running Python service; `GET /claims-analytics` returned volumes/processing/risk from the service. |
| Capstone controlled-failure drill | Removing the settlement row lock made `capstone.test.ts` fail (6 × HTTP 500, still only 1 payment); restoring it made it pass again. Details: [CAPSTONE.md](CAPSTONE.md). |
| Encrypted backup + restore drill | AES-256 GPG backup, checksum verified, restored into a throwaway DB, all 8 table counts matched: [evidence/restore-drill.txt](evidence/restore-drill.txt) |
| Least-privilege DB role | DDL/TRUNCATE/audit tampering denied; app works normally on the role: [evidence/db-least-privilege.txt](evidence/db-least-privilege.txt) |
| Demo seed on a fresh database without Redis | completed, exit code 0 |

Not run: browser e2e (`web/e2e`, manual workflow), Docker image builds to completion (sandbox network), live Render deployment (done by the repository owner).
