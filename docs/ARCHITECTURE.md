# InsureCore architecture

InsureCore is a multi-tenant insurance platform for policies and claims. It has four runtime parts and two data stores.

| Part | Tech | What it does |
|---|---|---|
| `web` | Next.js 15 (App Router), Tailwind, TanStack Query | UI for policyholders, agents, underwriters, claims officers, finance and admins. A BFF layer keeps tokens in httpOnly cookies, proxies `/api/proxy/*` to the API and checks the request origin (CSRF). |
| `api` | Express 5 + TypeScript, zod, `pg` | The system of record: quotes, policies, endorsements, premiums, claims, documents, decisions, payments, audit. All authorization happens here. |
| `worker` | Same image as `api` (`src/worker.ts`), BullMQ | Background jobs: notification delivery (lease-based, exactly once), premium-due reminders, policy expiry, a sweeper that recovers lost jobs, and the failed-jobs ledger with replay. |
| `analytics-py` | FastAPI + Pydantic v2, `Decimal` | The rating and eligibility engine (authoritative premium calculation, explicit rule versions `v1`/`v2`) and claims analytics (volumes, processing time, anomaly indicators, risk by line). Advisory only: it never approves or pays anything. |
| PostgreSQL 16 | | Every table carries `org_id`. Composite foreign keys `(org_id, id)` stop cross-tenant references. Triggers enforce the claim state machine and keep audit, decision and assessment rows append-only. |
| Redis 7 | | Job queue only. The API keeps working when Redis is down (jobs are re-queued by the sweeper). |

Mocked third parties (clearly labelled in the UI and code): **payment sandbox** (`api/src/integrations/payments.ts`), **identity/KYC mock** (`identity.ts`), **email/SMS sandbox** (`messaging.ts`, writes to `message_outbox`), **object storage** (`storage.ts`: private Postgres blob store, or S3-compatible storage when `S3_BUCKET` and keys are set), **AI model** (deterministic mock provider).

## System diagram

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js pages<br/>role-based navigation]
  end
  subgraph Web["web (Next.js server)"]
    BFF[BFF routes<br/>/api/auth/*, /api/proxy/*<br/>httpOnly cookies + origin check]
  end
  subgraph API["api (Express)"]
    MW[request id, auth, tenancy,<br/>RBAC, rate limit, validation]
    MOD[insurance modules<br/>quotes, policies, claims,<br/>documents, settlement]
    IDEM[Idempotency-Key store]
    AUD[audit writer]
    INT[integrations: payments, KYC,<br/>email/SMS, storage]
  end
  PY["analytics-py (FastAPI)<br/>rating engine + claims analytics"]
  W["worker (BullMQ)"]
  PG[(PostgreSQL 16)]
  R[(Redis)]
  PAY[[Payment sandbox<br/>MOCK]]
  UI -->|HTTPS| BFF -->|Bearer JWT| MW --> MOD
  MOD --> IDEM --> PG
  MOD --> AUD --> PG
  MOD -->|service token, 5s timeout, 2 tries| PY
  MOD --> INT
  INT --> PAY
  PAY -. signed webhook .-> MW
  MOD -->|enqueue| R --> W --> PG
```

## Data flow: approve and settle a claim (the capstone path)

```mermaid
sequenceDiagram
  autonumber
  actor CO as Claims officer
  actor FO as Finance officer
  participant W as web (BFF)
  participant A as api
  participant DB as PostgreSQL
  participant P as Payment sandbox (mock)
  CO->>W: Record decision (approve, amount, reason)
  W->>A: POST /claims/:id/decision  {version} + Idempotency-Key
  A->>DB: BEGIN; SELECT claim FOR UPDATE
  A->>A: status must be under_review/appealed; version must match
  A->>A: re-check eligibility (dates, coverage, exclusions, deductible, remaining limit)
  A->>DB: INSERT claim_decisions (UNIQUE claim_id+stage), UPDATE claim -> approved, INSERT audit_logs; COMMIT
  A-->>W: 200 (stored for key replay)
  FO->>W: Pay settlement
  W->>A: POST /claims/:id/settlement + Idempotency-Key (same key on retry)
  A->>DB: BEGIN; lock claim; must be approved; INSERT payments (partial UNIQUE: one live settlement per claim); COMMIT
  A->>P: charge(amount, provider key = payment key)  [retries only on timeouts]
  P-->>A: succeeded / declined
  A->>DB: BEGIN; UPDATE payment; claim -> settled (trigger checks transition); audit; COMMIT
  A-->>W: 201 {payment}
  Note over A,DB: A second request with the same key replays the stored response.<br/>A request with a different key gets 409 ALREADY_SETTLED / SETTLEMENT_IN_PROGRESS.
```

## Data flow: quote to policy

```mermaid
sequenceDiagram
  actor AG as Agent / policyholder
  participant A as api
  participant PY as rating engine (Python)
  participant ID as KYC mock
  participant DB as PostgreSQL
  AG->>A: POST /insured, then POST /insured/:id/verify
  A->>ID: verify(name, dob, last4)
  A->>DB: kyc_status + audit
  AG->>A: POST /quotes {product, sum insured, term, risk}
  A->>PY: POST /v1/engine/quote (age, risk, claims history, rule_version)
  PY-->>A: premium, breakdown, decision (quoted / referred)
  A->>DB: INSERT quote (premium, breakdown, rule_version) + audit
  Note over A: referred quotes need an underwriter (POST /quotes/:id/underwrite)
  AG->>A: POST /policies {quoteId}
  A->>DB: lock quote; KYC must be verified; snapshot coverages into policy_coverages; premium row; audit
```

## Core domain ER (summary)

The full, generated ER diagram of every table is in [ER_DIAGRAM.md](ER_DIAGRAM.md).

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  organizations ||--o{ products : sells
  products ||--o{ coverages : defines
  organizations ||--o{ insured_parties : has
  insured_parties ||--o{ quotes : requests
  products ||--o{ quotes : prices
  quotes ||--o| policies : "issued as (once)"
  policies ||--o{ policy_coverages : "snapshot of"
  policies ||--o{ premiums : bills
  policies ||--o{ endorsements : changes
  policies ||--o| policies : "renewed_from (once)"
  policies ||--o{ claims : covers
  claims ||--o{ claim_documents : evidence
  claims ||--o{ claim_assessments : assessed
  claims ||--o{ claim_decisions : "decided (one per stage)"
  claims ||--o| appeals : "appealed (once)"
  claims ||--o{ payments : "settled (one live payment)"
  premiums ||--o{ payments : "paid by"
  organizations ||--o{ audit_logs : "append-only"
  claim_documents }o--|| object_blobs : "stored in (mock storage)"
```

## Key design decisions

1. **The backend enforces everything.** Role permissions (`api/src/domain/rbac.ts`) and record-level scopes (`api/src/domain/access.ts`) run on every request. The UI hides actions only for convenience. Other tenants' records return 404, so their existence is not revealed.
2. **Double approval and double payment are blocked at three layers:** row locks plus optimistic `version` checks in the service; `Idempotency-Key` replay; and database constraints (`claim_decisions UNIQUE(claim_id, stage)`, partial unique index `payments_one_settlement_uq`, the `enforce_claim_transition` trigger).
3. **Money is exact.** Postgres `numeric(14,2)`, integer cents in TypeScript, `Decimal` with ROUND_HALF_UP in Python. TypeScript and Python check the same golden cases (`rules/golden_claims.json`).
4. **Rules are versioned.** Each product carries a `rule_version`. Quotes and policies store the version they were priced with, and policies snapshot their coverage terms so later product edits never change an issued policy.
5. **Sensitive data is minimised.** Only the last 4 digits and a hash of the synthetic national ID are stored. Date of birth is masked for roles without `insured:read_sensitive`. Logs carry ids, not personal data. Analytics receives pseudonymous ids and numbers only.
6. **Evidence documents are private.** There are no public URLs. Every read goes through `GET /documents/:id/content`, which checks the role and the record, sends `Cache-Control: no-store`, and writes an audit entry (denied reads are audited too). Uploads are checked by magic bytes, limited to 2 MB, and hashed with SHA-256. Deletes are soft deletes.
