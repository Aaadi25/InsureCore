# InsureCore

A multi-tenant insurance platform for policy and claims management. Agents quote and issue policies, underwriters approve referrals and endorsements, policyholders file claims and upload evidence, claims officers assess and decide, finance pays settlements, and admins see reports and the audit trail. Premiums come from a Python rating engine with versioned rules. Claims are protected so that **a claim can never be approved or paid twice**.

> Educational project. **All data is synthetic** and every third-party service is a **labelled mock** (payments, identity/KYC, email/SMS, object storage, AI model). Do not use it with real people, payments or documents.

| | |
|---|---|
| Live app | `https://<your-web>.onrender.com` (add after deploying, see [RUN.md](RUN.md)) |
| API base URL | `https://<your-api>.onrender.com/api/v1` (Swagger UI: `/api/docs`) |
| Stack | Next.js 15 + Tailwind · Express 5 + TypeScript · FastAPI (Python 3.11) · PostgreSQL 16 · Redis 7 · Docker · GitHub Actions |

## Screenshots

| Login | Dashboard |
|---|---|
| ![Login](docs/screenshots/login.png) | ![Dashboard](docs/screenshots/dashboard.png) |
| **Capstone result (claim settled once)** | **CI green** |
| ![Capstone](docs/screenshots/capstone.png) | ![CI](docs/screenshots/ci.png) |

## Demo logins (seeded, synthetic)

Password for every demo account: `Demo-Passw0rd-2026!`

| Role | Email |
|---|---|
| Administrator | `admin@insurecore.test` |
| Insurance agent | `agent@insurecore.test` |
| Underwriter | `underwriter@insurecore.test` |
| Claims officer | `claims@insurecore.test` |
| Claims officer (second, for appeals / four-eyes) | `claims2@insurecore.test` |
| Finance officer | `finance@insurecore.test` |
| Policyholder | `holder@insurecore.test` |
| Policyholder (second, for access tests) | `holder2@insurecore.test` |
| Admin of another tenant (isolation tests) | `other-admin@insurecore.test` |

The seed creates two tenants ("InsureCore Demo" and "Northwind Mutual"), four products (motor, home, health, travel), three policies, and claims in every state (submitted, incomplete, under review, approved, rejected, settled). Change these passwords before showing the app to anyone outside the review.

## Documentation

| Topic | File |
|---|---|
| Assessment coverage matrix (all 15 + capstone + Sections 8/9) | [docs/ASSESSMENTS.md](docs/ASSESSMENTS.md) |
| Architecture, data-flow and domain ER diagrams | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Full ER diagram (generated from the schema) | [docs/ER_DIAGRAM.md](docs/ER_DIAGRAM.md) |
| Capstone: never approved/paid twice, eligibility, controlled-failure drill | [docs/CAPSTONE.md](docs/CAPSTONE.md) |
| Business rules (rating v1/v2, eligibility, workflow) | [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) |
| Incident runbooks (5 scenarios) | [docs/INCIDENTS.md](docs/INCIDENTS.md) |
| Git governance, branch protection, release tags | [docs/GOVERNANCE.md](docs/GOVERNANCE.md) |
| Deployment, HTTPS, backups, restore drills, audit monitoring | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| Test execution report | [docs/TEST_REPORT.md](docs/TEST_REPORT.md) |
| API: OpenAPI · Python OpenAPI · Postman | [api/openapi.yaml](api/openapi.yaml) · [docs/analytics-openapi.json](docs/analytics-openapi.json) · [docs/postman/](docs/postman/InsureCore.postman_collection.json) |

## Prerequisites

- Node.js 22 and npm
- Python 3.11+
- Docker Desktop (for Postgres + Redis locally, or the whole stack)
- Git

## Environment

Copy `.env.example` to `.env` in the repo root and replace every `CHANGE_ME`. The api scripts read `../.env` automatically. Leave the optional integration variables empty to use the labelled mocks.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | api, worker | `postgres://app:<POSTGRES_PASSWORD>@localhost:5432/app` locally; Neon pooled URL with `?sslmode=require` in production |
| `POSTGRES_PASSWORD` | docker compose | password for the local Postgres container |
| `JWT_ACCESS_SECRET` | api | at least 32 random characters |
| `ANALYTICS_SERVICE_URL`, `ANALYTICS_SERVICE_TOKEN` | api, analytics-py | the token is shared by both services |
| `CORS_ORIGIN`, `APP_URL` | api | the web URL |
| `API_URL` | web | the API URL (server side only) |
| `REDIS_URL` | api, worker | optional; without it jobs wait, while the API keeps working |
| `WEBHOOK_SIGNING_SECRET` | api | HMAC secret for the payment webhook |
| `S3_*` | api | optional private bucket; empty = documents stored privately in Postgres (mock storage) |

## Run locally (Windows PowerShell)

```powershell
copy .env.example .env      # then edit .env and replace CHANGE_ME values
docker compose up -d postgres redis

cd api;  npm ci; npm run migrate; npm run seed; npm run dev          # API on http://localhost:4000
# new terminal
cd analytics-py; python -m venv .venv; .\.venv\Scripts\Activate.ps1; pip install -r requirements.txt
$env:ANALYTICS_SERVICE_TOKEN="<same token as in .env>"; uvicorn service.main:app --port 8000
# new terminal
cd web;  npm ci; npm run dev                                         # http://localhost:3000
# optional new terminal: background worker
cd api;  npm run worker
```

Everything in containers instead: `docker compose --profile app up -d --build`, then seed once with `cd api; npm run seed`.

### Migrations and seed

- `npm run migrate` (in `api/`) applies `api/migrations/*.sql` in order and records them in `schema_migrations`. It is safe to run again.
- `npm run seed` creates the demo tenants, users and data. It exits without changes if the demo admin already exists. It does not need the Python service or Redis.

## Tests

```powershell
cd api;  npm run typecheck; npm test; npm run ai:eval   # needs Postgres + Redis (docker compose up -d postgres redis) and a test DATABASE_URL
cd web;  npm run typecheck; npm run lint; npm test; npm run build
cd analytics-py; ruff check .; pytest -q
```

The API tests need a separate test database. CI uses `postgres://app:app_dev@localhost:5432/app_test`; see `.github/workflows/ci.yml` for the full test environment. Latest results are in [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

## Deploy (Neon + Render)

Short version below. The step-by-step guide is in [RUN.md](RUN.md) and the security notes are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

1. Neon: create a database and copy the **direct** and **pooled** URLs (`?sslmode=require`).
2. From PowerShell: `$env:DATABASE_URL="<neon direct url>"; cd api; npm ci; npm run migrate; npm run seed`
3. Render: three Docker web services from this repo, with root directories `analytics-py`, `api` and `web`, and the env vars from the table above.
4. Open `/health` on the API and the analytics service once (free services sleep), then log in on the web URL.

## Mocks (clearly labelled)

| Integration | Mock behaviour | File |
|---|---|---|
| Payment sandbox | No money moves. Amount `13.13` is declined; `99.99` times out once (to show safe retries). Signed webhook supported. | `api/src/integrations/payments.ts` |
| Identity / KYC | National IDs ending `0000` fail verification; everything else passes | `api/src/integrations/identity.ts` |
| Email / SMS | Messages are written (masked, deduplicated) to the `message_outbox` table instead of being sent | `api/src/integrations/messaging.ts` |
| Object storage | Private storage in Postgres (`object_blobs`) unless S3 bucket and keys are configured | `api/src/integrations/storage.ts` |
| AI assistant | Deterministic mock model, labelled "Demo model (mock)" in the UI; human approval needed for any write | `api/src/modules/ai/` |

## Known limitations

- All integrations are sandboxes or mocks (see above). There are no real payments, identity checks or messages.
- On Render free tier, services sleep after inactivity. The first request can take 30–60 s, and the first quote after a cold start can return a safe "engine unavailable" error until the analytics service is awake. Open `/health` first.
- Without `REDIS_URL` on Render, background jobs (notification delivery, premium reminders, policy expiry) are queued but not processed. Everything else works.
- Neon free tier has no IP allow-list, so the database is reachable with credentials over TLS only (see DEPLOYMENT.md for how to close this).
- Documents are limited to 2 MB (PDF, PNG, JPEG, text) and are not virus-scanned.
- The claims analytics and anomaly indicators are advisory only and never make decisions.
- Currency is shown in INR. There is no multi-currency support.
- Browser end-to-end tests (`web/e2e`, Playwright) are a manual workflow and are not a CI gate.
- Screenshots are added by the repository owner (`docs/screenshots/`).
