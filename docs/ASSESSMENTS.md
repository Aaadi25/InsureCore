# Assessment coverage (all 15 + capstone + Sections 8 and 9)

Status legend: **Done** = implemented and covered by automated tests that pass (see [TEST_REPORT.md](TEST_REPORT.md)). **Mock** = a sandbox stand-in, labelled in code and UI. **You** = a step only the repository owner can do (GitHub/Render settings, screenshots).

Demo logins are in the README. Every assessment below can be shown from the seeded demo data.

| # | Assessment | Status | Where (code) | Tests | How to demo |
|---|---|---|---|---|---|
| 01 | Insurance frontend: policyholder portal, agent quote workflow, underwriter dashboard, claims review, document upload, admin reporting | Done | `web/src/app/orgs/[orgId]/` → `page.tsx` (dashboard), `quotes/`, `policies/`, `policies/[id]/`, `claims/`, `claims/[id]/`, `reports/`; shared style in `components/OrgShell.tsx`, `States.tsx` | `web/test/ui.test.tsx`, `assistant.test.tsx`, `bff.test.ts` | Log in as `holder@` (own policies/claims only), `agent@` (Quotes → new quote → issue), `underwriter@` (referred quotes, endorsements), `claims@` (claim review, upload), `admin@` (Reports, Audit) |
| 02 | Backend APIs: quotes, policy issue, renewal, endorsement, claims, evidence, assessment, appeal, settlement | Done | `api/src/modules/insurance/*.routes.ts`, `claims.service.ts` | `api/test/insurance.test.ts`, `claims.test.ts`, `capstone.test.ts` | Swagger UI at `/api/docs`, or the Postman collection |
| 03 | Database: products, coverage, policies, premiums, insured parties, claims, documents, decisions, payments, immutable audit history | Done | `api/migrations/004_insurance.sql` (+ 001–003 core) | DB constraint/trigger tests in `capstone.test.ts`, `claims.test.ts`, `security.test.ts` ("audit log is append-only") | [ER_DIAGRAM.md](ER_DIAGRAM.md), [ARCHITECTURE.md](ARCHITECTURE.md) |
| 04 | Access security: role-based + record-level access, document permissions, sensitive fields, traceable approvals | Done | `api/src/domain/rbac.ts`, `access.ts`; document route in `claims.routes.ts`; maker-checker in endorsements and appeals | `api/test/security.test.ts` (tenant isolation, record scope, document permissions, masking, safe errors) | `holder2@` cannot see `holder@`'s claim (404); `agent@` cannot open evidence (403); Audit trail shows who approved what |
| 05 | Python premium + eligibility engine (Decimal, explicit rule versions) | Done | `analytics-py/analytics_core/rating.py`, `eligibility.py`, `/v1/engine/*` | `analytics-py/tests/test_engine.py`, `test_service.py`; shared golden file `rules/golden_claims.json` | `python -m analytics_core.cli sample_data/quote_examples.json`; `python benchmark.py 100000` |
| 06 | FastAPI claims analytics (volumes, processing time, anomalies, risk; no automatic decisions) | Done | `analytics_core/claims.py`, `POST /v1/analytics/claims`; API proxy `GET /claims-analytics` (pseudonymous ids only) | `test_claims_analytics.py`, `test_service.py` | Reports page (`admin@`, `underwriter@`, `finance@`) |
| 07 | Claims workflow: submission, completeness, assignment, approve/reject, appeal, settlement, idempotent transitions | Done | `claims.service.ts`, `domain/claimStatus.ts`, trigger `enforce_claim_transition`, `lib/idempotency.ts` | `claims.test.ts` (workflow), `capstone.test.ts` | Claims page: submitted → incomplete → under review → approved → settled; rejected → appealed |
| 08 | Integrations: payment sandbox, object storage, identity mock, email/SMS sandbox, signatures and retries | Done (Mock) | `api/src/integrations/payments.ts`, `storage.ts`, `identity.ts`, `messaging.ts`; signed webhook `modules/webhooks` | `platform.test.ts` (webhook signatures, duplicates), `capstone.test.ts` (provider retry/timeout), `insurance.test.ts` (KYC, premium payment), `claims.test.ts` (outbox) | Pay a premium (sandbox); KYC with an ID ending 0000 fails; `message_outbox` rows after claim events |
| 09 | Docker stack: policy API, analytics, document worker, PostgreSQL, Redis, frontend, health checks, secure config | Done | `api/Dockerfile`, `web/Dockerfile`, `analytics-py/Dockerfile`, `docker-compose.yml` (dev, 127.0.0.1-only ports), `docker-compose.prod.yml` | CI `docker-build` job; local `docker build` results in TEST_REPORT | `docker compose --profile app up -d --build`. The `worker` container is the background/document worker: notifications, reminders, expiry, sweeper. Upload validation itself is synchronous in the API |
| 10 | Git governance: reviewed rule changes, protected branches, migration review, issue traceability, release tags | Done + You | `.github/CODEOWNERS`, `pull_request_template.md`, `ISSUE_TEMPLATE/`, [GOVERNANCE.md](GOVERNANCE.md) | `test_rule_versions_are_explicit_and_independent` | You: enable the branch ruleset + `production` environment reviewers (steps in GOVERNANCE.md) |
| 11 | CI/CD: calculation tests, API tests, security/dependency scans, image builds, staging, approval-controlled release | Done + You | `.github/workflows/ci.yml` (blocking tests, advisory `npm audit`/`pip-audit`), `publish.yml`, `deploy.yml` (staging → approved production, auto-rollback) | the CI run itself | You: push and screenshot the green Actions run (`docs/screenshots/ci.png`) |
| 12 | Claims/policy testing: expiry, coverage boundaries, duplicates, concurrent approvals, payout idempotency, document authorization | Done | `api/test/*.test.ts` | "coverage boundaries…", "duplicate claim…", "expires lapsed policies…", "10 concurrent approvals…", "same Idempotency-Key replay…", "document permissions" | `cd api; npm test` |
| 13 | API documentation: quote, policy, endorsement, claim, assessment, appeal, settlement, webhook contracts | Done | `api/openapi.yaml` (served at `/api/docs`), `docs/analytics-openapi.json`, `docs/postman/InsureCore.postman_collection.json` | `api/test/openapi.test.ts` (spec is valid and routes are documented) | Import the Postman file and run *Log in* → *Current user* |
| 14 | Deployment: HTTPS, secure document storage, restricted DB access, encrypted backups, audit monitoring, restore drills | Done + You | [DEPLOYMENT.md](DEPLOYMENT.md), `infra/backup.sh`, `restore-verify.sh`, `db-least-privilege.sql`, `alerts.yml`, `Caddyfile` | real drills: `docs/evidence/restore-drill.txt`, `db-least-privilege.txt` | You: deploy on Neon + Render (RUN.md), then add the live URLs to the README |
| 15 | Incident simulation: duplicate settlement, incorrect premium, missing evidence, unauthorized document access, failed workflow | Done | [INCIDENTS.md](INCIDENTS.md) | each scenario names its regression tests | Run the listed `npx vitest run -t "…"` commands |
| Capstone | Never approved or paid twice; eligibility on dates, coverage, exclusions, documented rules; reproduce → fix → regression | Done | [CAPSTONE.md](CAPSTONE.md), [BUSINESS_RULES.md](BUSINESS_RULES.md) | `api/test/capstone.test.ts` (14 tests) + eligibility tests | Controlled-failure drill in CAPSTONE.md §2 |

## Section 8: cross-cutting non-functional requirements

| Area | How it is met |
|---|---|
| Security | Server-side RBAC + record scope + tenant checks on every route. zod validation (`.strict()` bodies). Secrets only in env. HTTPS on Render/Caddy. Least-privilege DB role. Logs carry ids, not personal data (national ID never stored in full, DOB masked). Rate limiting on auth and AI. |
| Reliability | Timeouts on every outbound call (engine 5 s, payments, AI). Retries only for idempotent or transient cases. `Idempotency-Key` on money-moving POSTs. Webhook dedupe. Queue works when Redis is down, with a dead-letter ledger and replay. Notification delivery uses a lease (exactly once). |
| Performance | All lists are paginated (`page`, `limit ≤ 100`). Indexes on `(org_id, status)`, `(org_id, created_at)`, claim/policy lookups and audit resource. List queries use joins, not per-row lookups. Benchmark: 100,000 quotes rated in 0.76 s and 100,000 claims analysed in 0.83 s (`analytics-py/benchmark.py`, sandbox run). |
| Accessibility & usability | Semantic forms with labels, `aria-invalid` and visible error text. `role="alert"` / `role="status"`. Keyboard-reachable nav with `aria-current`. Loading, empty and error states on every page. Responsive grid with a mobile sidebar. Chart has a text alternative. No animations. |
| Maintainability | Modules per domain. Typed contracts (TypeScript strict, zod, Pydantic). ESLint and ruff. Numbered SQL migrations. Configuration documented in `.env.example`. |
| Observability | JSON logs with request id (also returned to clients). `/health`, `/ready`. Prometheus `/metrics`. Alert rules. Claim timeline built from the audit log. |
| Data integrity | FK + CHECK + UNIQUE/partial unique constraints, transactions with row locks, explicit state machine in a trigger, append-only audit/decision/assessment tables, backup and restore validated. |

## Section 9: submission package

| Item | Where |
|---|---|
| GitHub repository URL with source and commit history | You push (RUN.md step 2) |
| Live application URL and API base URL | You deploy (RUN.md steps 3–5), then paste the URLs into the README "Live demo" section |
| README: prerequisites, env, migrations, seed, run, test, deploy | `README.md`, `RUN.md` |
| Architecture, ER and data-flow diagrams | `docs/ARCHITECTURE.md`, `docs/ER_DIAGRAM.md` |
| OpenAPI and Postman | `api/openapi.yaml` (+ `/api/docs`), `docs/analytics-openapi.json`, `docs/postman/InsureCore.postman_collection.json` |
| Automated tests and test execution report | `api/test`, `web/test`, `analytics-py/tests`, `docs/TEST_REPORT.md` |
| Dockerfiles and Compose | `api/`, `web/`, `analytics-py/` Dockerfiles; `docker-compose.yml`, `docker-compose.prod.yml` |
| GitHub Actions workflows and CI evidence | `.github/workflows/`; screenshot `docs/screenshots/ci.png` (you) |
| Deployment notes, HTTPS, backup/restore evidence | `docs/DEPLOYMENT.md`, `docs/evidence/` |
| Demo recording / live demo, known limitations | Live demo (you); limitations in README |
