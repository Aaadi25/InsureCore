# ER diagram (generated from the live schema)

Regenerate: `DATABASE_URL=... python3 infra/gen_er.py`. Every tenant table carries `org_id`; most foreign keys are composite `(org_id, id)` so a row can never reference another tenant's row.

```mermaid
erDiagram
  ai_agent_runs {
    uuid id PK
    uuid org_id
    uuid user_id
    uuid policy_id
    text goal
    text status
    text node
    jsonb plan
    text prompt_version
    uuid approved_by
    timestamptz approved_at
    text error
    timestamptz created_at
    timestamptz updated_at
  }
  ai_agent_steps {
    uuid run_id PK
    int4 step_index PK
    text tool
    jsonb args
    jsonb result
    timestamptz created_at
  }
  ai_chunks {
    int8 id PK
    uuid org_id
    text source_type
    uuid source_id
    uuid claim_id
    uuid policy_id
    int4 chunk_index
    text content
    text content_hash
    _float4 embedding
    text embedding_version
    text access_scope
    timestamptz retention_until
    timestamptz deleted_at
    timestamptz updated_at
  }
  ai_feedback {
    int8 id PK
    uuid org_id
    uuid ai_request_id
    uuid user_id
    int2 rating
    text correction
    timestamptz created_at
  }
  ai_requests {
    uuid id PK
    uuid org_id
    uuid user_id
    text request_id
    text kind
    text prompt_version
    text provider
    text model
    text status
    text error_code
    int4 latency_ms
    int4 tokens_in
    int4 tokens_out
    int4 sources
    timestamptz created_at
  }
  appeals {
    uuid id PK
    uuid org_id
    uuid claim_id
    text reason
    uuid filed_by
    text outcome
    timestamptz created_at
  }
  audit_logs {
    int8 id PK
    uuid org_id
    uuid actor_id
    text action
    text resource_type
    text resource_id
    text outcome
    text request_id
    text ip
    jsonb metadata
    timestamptz created_at
  }
  claim_assessments {
    uuid id PK
    uuid org_id
    uuid claim_id
    uuid assessor_id
    text recommendation
    numeric assessed_amount
    text notes
    timestamptz created_at
  }
  claim_decisions {
    uuid id PK
    uuid org_id
    uuid claim_id
    text stage
    text decision
    numeric amount
    text reason
    uuid decided_by
    timestamptz created_at
  }
  claim_documents {
    uuid id PK
    uuid org_id
    uuid claim_id
    uuid uploader_id
    text doc_type
    text object_key
    text filename
    text content_type
    int8 size_bytes
    text sha256
    timestamptz deleted_at
    timestamptz created_at
  }
  claim_notes {
    uuid id PK
    uuid org_id
    uuid claim_id
    uuid author_id
    text body
    timestamptz created_at
  }
  claims {
    uuid id PK
    uuid org_id
    text claim_number
    uuid policy_id
    uuid claimant_user_id
    text coverage_code
    text cause
    date incident_date
    numeric amount_claimed
    text description
    claim_status status
    uuid assigned_to
    numeric approved_amount
    timestamptz decided_at
    timestamptz settled_at
    int4 version
    timestamptz created_at
    timestamptz updated_at
  }
  coverages {
    uuid id PK
    uuid org_id
    uuid product_id
    text code
    text name
    numeric limit_ratio
    numeric deductible
    _text exclusions
    _text required_docs
  }
  endorsements {
    uuid id PK
    uuid org_id
    uuid policy_id
    text kind
    jsonb changes
    numeric premium_delta
    date effective_date
    text status
    uuid requested_by
    uuid decided_by
    timestamptz created_at
  }
  failed_jobs {
    int8 id PK
    text queue
    text job_id
    text name
    jsonb data
    text error
    int4 attempts
    timestamptz failed_at
    timestamptz replayed_at
  }
  idempotency_keys {
    uuid org_id PK
    text key PK
    uuid user_id
    text route
    text request_hash
    int4 status_code
    jsonb response
    timestamptz created_at
  }
  insured_parties {
    uuid id PK
    uuid org_id
    uuid user_id
    text full_name
    text email
    date date_of_birth
    text national_id_hash
    bpchar national_id_last4
    text kyc_status
    text kyc_ref
    uuid created_by
    timestamptz created_at
  }
  invitations {
    uuid id PK
    uuid org_id
    text email
    org_role role
    text token_hash
    invitation_status status
    uuid invited_by
    timestamptz expires_at
    timestamptz created_at
  }
  memberships {
    uuid org_id PK
    uuid user_id PK
    org_role role
    timestamptz created_at
  }
  message_outbox {
    int8 id PK
    uuid org_id
    text channel
    text recipient_masked
    text template
    text dedupe_key
    text status
    int4 attempts
    timestamptz created_at
  }
  notifications {
    uuid id PK
    uuid org_id
    uuid user_id
    text type
    text dedupe_key
    jsonb payload
    timestamptz delivered_at
    timestamptz read_at
    timestamptz created_at
    timestamptz delivery_claimed_at
    int4 delivery_attempts
  }
  object_blobs {
    text key PK
    bytea content
    text content_type
    timestamptz created_at
  }
  organizations {
    uuid id PK
    text name
    text slug
    timestamptz created_at
  }
  payments {
    uuid id PK
    uuid org_id
    text kind
    uuid policy_id
    uuid claim_id
    uuid premium_id
    numeric amount
    text status
    text provider
    text provider_ref
    text idempotency_key
    uuid created_by
    timestamptz created_at
    timestamptz updated_at
  }
  policies {
    uuid id PK
    uuid org_id
    text policy_number
    uuid quote_id
    uuid insured_id
    uuid product_id
    uuid holder_user_id
    uuid agent_id
    policy_status status
    date effective_from
    date effective_to
    numeric sum_insured
    numeric premium
    text rule_version
    uuid renewed_from
    int4 version
    timestamptz created_at
  }
  policy_coverages {
    uuid org_id
    uuid policy_id PK
    text code PK
    text name
    numeric limit_amount
    numeric deductible
    _text exclusions
    _text required_docs
  }
  premiums {
    uuid id PK
    uuid org_id
    uuid policy_id
    text reason
    numeric amount
    date due_date
    text status
    timestamptz created_at
  }
  products {
    uuid id PK
    uuid org_id
    text code
    text name
    text line
    text rule_version
    bool active
    timestamptz created_at
  }
  quotes {
    uuid id PK
    uuid org_id
    uuid insured_id
    uuid product_id
    uuid created_by
    numeric sum_insured
    int4 term_months
    jsonb risk
    numeric premium
    jsonb breakdown
    text rule_version
    quote_status status
    text referral_reason
    uuid underwriter_id
    date valid_until
    int4 version
    timestamptz created_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id
    uuid family_id
    text token_hash
    timestamptz expires_at
    timestamptz revoked_at
    timestamptz created_at
  }
  team_members {
    uuid org_id
    uuid team_id PK
    uuid user_id PK
  }
  teams {
    uuid id PK
    uuid org_id
    text name
    timestamptz created_at
  }
  users {
    uuid id PK
    text email
    text name
    text password_hash
    bool is_platform_admin
    bool is_active
    timestamptz created_at
  }
  webhook_events {
    text provider PK
    text event_id PK
    timestamptz received_at
  }
  organizations ||--o{ ai_agent_runs : has
  policies ||--o{ ai_agent_runs : has
  users ||--o{ ai_agent_runs : has
  ai_agent_runs ||--o{ ai_agent_steps : has
  organizations ||--o{ ai_chunks : has
  ai_requests ||--o{ ai_feedback : has
  users ||--o{ ai_feedback : has
  organizations ||--o{ ai_requests : has
  users ||--o{ ai_requests : has
  claims ||--o{ appeals : has
  users ||--o{ appeals : has
  organizations ||--o{ audit_logs : has
  users ||--o{ audit_logs : has
  claims ||--o{ claim_assessments : has
  users ||--o{ claim_assessments : has
  claims ||--o{ claim_decisions : has
  users ||--o{ claim_decisions : has
  claims ||--o{ claim_documents : has
  users ||--o{ claim_documents : has
  claims ||--o{ claim_notes : has
  users ||--o{ claim_notes : has
  policies ||--o{ claims : has
  policy_coverages ||--o{ claims : has
  users ||--o{ claims : has
  products ||--o{ coverages : has
  policies ||--o{ endorsements : has
  users ||--o{ endorsements : has
  organizations ||--o{ idempotency_keys : has
  users ||--o{ idempotency_keys : has
  memberships ||--o{ insured_parties : has
  organizations ||--o{ insured_parties : has
  users ||--o{ insured_parties : has
  organizations ||--o{ invitations : has
  users ||--o{ invitations : has
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  organizations ||--o{ message_outbox : has
  organizations ||--o{ notifications : has
  users ||--o{ notifications : has
  claims ||--o{ payments : has
  organizations ||--o{ payments : has
  policies ||--o{ payments : has
  premiums ||--o{ payments : has
  users ||--o{ payments : has
  insured_parties ||--o{ policies : has
  products ||--o{ policies : has
  quotes ||--o{ policies : has
  users ||--o{ policies : has
  policies ||--o{ policy_coverages : has
  policies ||--o{ premiums : has
  organizations ||--o{ products : has
  insured_parties ||--o{ quotes : has
  products ||--o{ quotes : has
  users ||--o{ quotes : has
  users ||--o{ refresh_tokens : has
  memberships ||--o{ team_members : has
  teams ||--o{ team_members : has
  organizations ||--o{ teams : has
```
