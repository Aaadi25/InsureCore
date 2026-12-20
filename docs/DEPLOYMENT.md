# Deployment notes (Assessment 14)

The demo runs on **Neon** (managed PostgreSQL 16) and **Render** (three Docker web services). A self-hosted option (one VM with Docker Compose, Caddy for automatic HTTPS, an internal network and nightly encrypted backups) is also in the repo for teams that need full control.

## Option A: Neon + Render (used for the live demo)

### 1. Neon (database)
1. Create a project (region close to Render, for example AWS Singapore or Frankfurt). Postgres 16.
2. Copy two connection strings from **Connect**:
   - **Direct** URL (host without `-pooler`): used only for migrations and seeding from your PC.
   - **Pooled** URL (host with `-pooler`): used by the running API.
   Both must end in `?sslmode=require`. Remove `&channel_binding=require` if Neon adds it.
3. From your PC (PowerShell), run migrations and the demo seed with the direct URL. The exact steps are in `RUN.md`.
4. Optional but recommended: create the least-privilege runtime role with `infra/db-least-privilege.sql` and give Render a URL for `insurecore_app` instead of the owner.

### 2. Render (three services, each **New → Web Service → from your GitHub repo**, runtime **Docker**)

| Service name | Root directory | Environment variables |
|---|---|---|
| `insurecore-analytics` | `analytics-py` | `ANALYTICS_SERVICE_TOKEN` = long random string |
| `insurecore-api` | `api` | `DATABASE_URL` = Neon pooled URL; `JWT_ACCESS_SECRET` = 64 random hex chars; `CORS_ORIGIN` and `APP_URL` = the web service URL; `ANALYTICS_SERVICE_URL` = the analytics service URL; `ANALYTICS_SERVICE_TOKEN` = same as above; `WEBHOOK_SIGNING_SECRET` = random string; `NODE_ENV=production` |
| `insurecore-web` | `web` | `API_URL` = the API service URL |

`REDIS_URL` is optional. Without Redis, background jobs are not delivered on Render free, but every API feature still works (the sweeper recovers jobs when a queue becomes available). Free services sleep after inactivity, so open `/health` on the analytics and API services once before a demo.

### 3. What this gives for each Assessment 14 requirement

| Requirement | How it is met | Evidence |
|---|---|---|
| **HTTPS** | Render terminates TLS with managed certificates on `*.onrender.com` (and on custom domains). The API sets HSTS and security headers through `helmet`. The web BFF uses `Secure`, `HttpOnly`, `SameSite=Lax` cookies in production. | Browser padlock on the live URL. `curl -I https://<api>/health` shows `strict-transport-security`. |
| **Secure document storage** | Evidence files are never public. They are stored privately in Postgres (`object_blobs`, encrypted at rest by Neon) or in a **private** S3-compatible bucket when `S3_BUCKET` and keys are set. They are only served by `GET /documents/:id/content` after role, record and tenant checks, with `no-store`, `nosniff` and `attachment`. Every read and every denied read is audited. | `api/test/security.test.ts` "document permissions". `docs/INCIDENTS.md` §4. |
| **Restricted database access** | TLS required (`sslmode=require`). The database is not reachable through the app's public routes. Separate owner (migrations) and runtime credentials. The least-privilege role `insurecore_app` has no DDL and cannot TRUNCATE or modify audit/decision/assessment history (triggers also block it). Self-hosted: Postgres is on an internal Docker network with no published port. **Limitation:** Neon free tier has no IP allow-list, so the endpoint is reachable with credentials over TLS. Use Neon's IP Allow (paid) or the self-hosted option to close it. | `docs/evidence/db-least-privilege.txt` |
| **Encrypted backups** | Neon keeps point-in-time restore history (managed, encrypted). In addition, `infra/backup.sh` makes a `pg_dump` encrypted with **GPG AES-256** (it refuses to run without a passphrase), sets owner-only file permissions and writes a SHA-256 checksum. Works against Neon (`BACKUP_DATABASE_URL`) or the self-hosted container. | `docs/evidence/restore-drill.txt` |
| **Restore drills** | `infra/restore-verify.sh` checks the checksum, decrypts, restores into a throwaway database (`restore_check`), compares row counts for the key tables, then drops it. Schedule: monthly, plus after every schema change. Neon alternative: create a branch from a past point in time and run the same count comparison. | `docs/evidence/restore-drill.txt` (real run, all counts matched) |
| **Audit monitoring** | Append-only `audit_logs` (triggers block UPDATE/DELETE), viewable in the *Audit trail* page (admin) and `GET /audit-logs`. Structured JSON logs with request ids (Render log stream). Prometheus metrics at `/metrics` (protect with `METRICS_TOKEN` in production) and alert rules in `infra/alerts.yml` (error rate, denied document reads, duplicate settlement attempts, payment provider failures, version-conflict spikes). External uptime check on `/health` and `/ready`. | `infra/alerts.yml`; `platform.test.ts` "exposes Prometheus metrics…" |

## Option B: self-hosted VM (Docker Compose + Caddy)

- `docker-compose.prod.yml`: only Caddy publishes ports 80/443. Postgres, Redis, API, worker and analytics are on an internal network. Images come from GHCR, tagged by commit SHA.
- `infra/Caddyfile`: automatic Let's Encrypt HTTPS, HSTS. Only webhooks, docs and health checks go straight to the API, and `/metrics` is not public.
- `infra/harden-server.md`: SSH hardening, firewall, unattended upgrades, secrets file mode 600, backup cron and monthly restore drill.
- CI/CD: `publish.yml` builds images. `deploy.yml` deploys staging automatically and production only after an approval in the GitHub `production` environment, with automatic rollback if `/ready` fails. It is disabled until the repo variable `DEPLOY_ENABLED=true` is set, so a fresh fork stays green.

## Secrets

- Never committed. `.env.example` and `.env.prod.example` contain placeholders only.
- On Render, secrets live in each service's **Environment** tab. On a VM, they live in `/opt/app/.env.prod` (mode 600).
- Rotate `JWT_ACCESS_SECRET` (this logs everyone out), `ANALYTICS_SERVICE_TOKEN` and `WEBHOOK_SIGNING_SECRET` independently.
