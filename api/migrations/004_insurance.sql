-- InsureCore domain: products, coverage, insured parties, quotes, policies, premiums, endorsements,
-- claims, evidence, assessments, decisions, appeals, payments. Every table carries org_id; children use composite FKs.
CREATE TYPE quote_status AS ENUM ('quoted','referred','accepted','declined','expired');
CREATE TYPE policy_status AS ENUM ('active','cancelled','expired');
CREATE TYPE claim_status AS ENUM ('submitted','incomplete','under_review','approved','rejected','appealed','settled','withdrawn');

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  line text NOT NULL CHECK (line IN ('motor','home','health','travel')),
  rule_version text NOT NULL DEFAULT 'v1',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, code)
);

CREATE TABLE coverages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  name text NOT NULL,
  limit_ratio numeric(5,4) NOT NULL CHECK (limit_ratio > 0 AND limit_ratio <= 1),   -- share of sum insured
  deductible numeric(14,2) NOT NULL DEFAULT 0 CHECK (deductible >= 0),
  exclusions text[] NOT NULL DEFAULT '{}',
  required_docs text[] NOT NULL DEFAULT '{invoice}',
  UNIQUE (org_id, id), UNIQUE (product_id, code),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE
);

-- Sensitive-field handling: the national ID is never stored in clear text. Only a salted hash (dedupe) and last 4 digits.
CREATE TABLE insured_parties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid,                                    -- portal login of the policyholder (optional)
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 160),
  email text NOT NULL CHECK (email = lower(email)),
  date_of_birth date NOT NULL CHECK (date_of_birth > '1900-01-01'),
  national_id_hash text NOT NULL,
  national_id_last4 char(4) NOT NULL,
  kyc_status text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending','verified','failed')),
  kyc_ref text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, national_id_hash),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id)
);

CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  insured_id uuid NOT NULL,
  product_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  sum_insured numeric(14,2) NOT NULL CHECK (sum_insured > 0),
  term_months int NOT NULL CHECK (term_months IN (6, 12)),
  risk jsonb NOT NULL DEFAULT '{}',
  premium numeric(14,2) NOT NULL CHECK (premium > 0),
  breakdown jsonb NOT NULL DEFAULT '{}',
  rule_version text NOT NULL,
  status quote_status NOT NULL DEFAULT 'quoted',
  referral_reason text,
  underwriter_id uuid REFERENCES users(id),
  valid_until date NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, insured_id) REFERENCES insured_parties(org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id)
);
CREATE INDEX quotes_org_status_idx ON quotes (org_id, status, created_at DESC);

CREATE TABLE policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  policy_number text NOT NULL,
  quote_id uuid,
  insured_id uuid NOT NULL,
  product_id uuid NOT NULL,
  holder_user_id uuid,
  agent_id uuid REFERENCES users(id),
  status policy_status NOT NULL DEFAULT 'active',
  effective_from date NOT NULL,
  effective_to date NOT NULL,
  sum_insured numeric(14,2) NOT NULL CHECK (sum_insured > 0),
  premium numeric(14,2) NOT NULL CHECK (premium > 0),
  rule_version text NOT NULL,
  renewed_from uuid,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to > effective_from),
  UNIQUE (org_id, id), UNIQUE (org_id, policy_number),
  UNIQUE (quote_id),                                -- a quote can be issued once (idempotent issuance)
  UNIQUE (renewed_from),                            -- a policy can be renewed once
  FOREIGN KEY (org_id, insured_id) REFERENCES insured_parties(org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id),
  FOREIGN KEY (org_id, quote_id) REFERENCES quotes(org_id, id),
  FOREIGN KEY (org_id, renewed_from) REFERENCES policies(org_id, id)
);
CREATE INDEX policies_holder_idx ON policies (org_id, holder_user_id);
CREATE INDEX policies_agent_idx ON policies (org_id, agent_id);

-- coverage snapshot at issue time: later product edits never change an issued contract
CREATE TABLE policy_coverages (
  org_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  limit_amount numeric(14,2) NOT NULL CHECK (limit_amount > 0),
  deductible numeric(14,2) NOT NULL CHECK (deductible >= 0),
  exclusions text[] NOT NULL DEFAULT '{}',
  required_docs text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (policy_id, code),
  FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id) ON DELETE CASCADE
);

CREATE TABLE premiums (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('issue','renewal','endorsement')),
  amount numeric(14,2) NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid','waived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id) ON DELETE CASCADE
);

CREATE TABLE endorsements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sum_insured_change','address_change','add_coverage_note')),
  changes jsonb NOT NULL DEFAULT '{}',
  premium_delta numeric(14,2) NOT NULL DEFAULT 0,
  effective_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by uuid NOT NULL REFERENCES users(id),
  decided_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),          -- maker-checker
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id) ON DELETE CASCADE
);

CREATE TABLE claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_number text NOT NULL,
  policy_id uuid NOT NULL,
  claimant_user_id uuid NOT NULL REFERENCES users(id),
  coverage_code text NOT NULL,
  cause text NOT NULL CHECK (cause ~ '^[a-z_]{2,40}$'),
  incident_date date NOT NULL,
  amount_claimed numeric(14,2) NOT NULL CHECK (amount_claimed > 0),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  status claim_status NOT NULL DEFAULT 'submitted',
  assigned_to uuid REFERENCES users(id),
  approved_amount numeric(14,2) CHECK (approved_amount IS NULL OR approved_amount >= 0),
  decided_at timestamptz,
  settled_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, claim_number),
  CHECK ((status = 'settled') = (settled_at IS NOT NULL)),
  FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id),
  FOREIGN KEY (policy_id, coverage_code) REFERENCES policy_coverages(policy_id, code)
);
-- duplicate claim guard: one live claim per policy + coverage + incident date
CREATE UNIQUE INDEX claims_duplicate_uq ON claims (policy_id, coverage_code, incident_date) WHERE status <> 'withdrawn';
CREATE INDEX claims_org_status_idx ON claims (org_id, status, created_at DESC);
CREATE INDEX claims_claimant_idx ON claims (org_id, claimant_user_id);

-- Claim state machine in the DB as well (defence in depth; mirrored in src/domain/claimStatus.ts)
CREATE FUNCTION enforce_claim_transition() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'submitted'    AND NEW.status IN ('under_review','incomplete','withdrawn')) OR
    (OLD.status = 'incomplete'   AND NEW.status IN ('submitted','withdrawn')) OR
    (OLD.status = 'under_review' AND NEW.status IN ('approved','rejected','incomplete')) OR
    (OLD.status = 'rejected'     AND NEW.status IN ('appealed')) OR
    (OLD.status = 'appealed'     AND NEW.status IN ('approved','rejected')) OR
    (OLD.status = 'approved'     AND NEW.status IN ('settled'))
  ) THEN
    RAISE EXCEPTION 'invalid claim status transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER claims_transition BEFORE UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION enforce_claim_transition();

CREATE TABLE claim_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  uploader_id uuid NOT NULL REFERENCES users(id),
  doc_type text NOT NULL CHECK (doc_type IN ('invoice','photo','police_report','medical_report','id_proof','other')),
  object_key text NOT NULL UNIQUE,
  filename text NOT NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
  sha256 text NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id) ON DELETE CASCADE
);
CREATE INDEX claim_documents_claim_idx ON claim_documents (org_id, claim_id) WHERE deleted_at IS NULL;

CREATE TABLE claim_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  assessor_id uuid NOT NULL REFERENCES users(id),
  recommendation text NOT NULL CHECK (recommendation IN ('approve','reject')),
  assessed_amount numeric(14,2) NOT NULL CHECK (assessed_amount >= 0),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id) ON DELETE CASCADE
);

-- CAPSTONE: at most ONE decision per claim per stage. A second concurrent approval cannot be stored.
CREATE TABLE claim_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('initial','appeal')),
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 2000),
  decided_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (claim_id, stage),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id) ON DELETE CASCADE
);

CREATE TABLE appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_id uuid NOT NULL UNIQUE,                    -- one appeal per claim
  reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 2000),
  filed_by uuid NOT NULL REFERENCES users(id),
  outcome text CHECK (outcome IN ('upheld','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id) ON DELETE CASCADE
);

-- CAPSTONE: a claim can have at most one non-failed settlement payment; idempotency keys are unique per org.
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('premium','settlement')),
  policy_id uuid NOT NULL,
  claim_id uuid,
  premium_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  provider text NOT NULL DEFAULT 'mock-pay',
  provider_ref text UNIQUE,
  idempotency_key text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key),
  CHECK ((kind = 'settlement') = (claim_id IS NOT NULL)),
  FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id),
  FOREIGN KEY (org_id, premium_id) REFERENCES premiums(org_id, id)
);
CREATE UNIQUE INDEX payments_one_settlement_uq ON payments (claim_id) WHERE kind = 'settlement' AND status <> 'failed';
CREATE UNIQUE INDEX payments_one_premium_uq ON payments (premium_id) WHERE kind = 'premium' AND status <> 'failed';

CREATE TABLE claim_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, claim_id) REFERENCES claims(org_id, id) ON DELETE CASCADE
);

-- Generic HTTP idempotency store (Idempotency-Key header): a replay returns the stored response, never re-executes.
CREATE TABLE idempotency_keys (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
  user_id uuid NOT NULL REFERENCES users(id),
  route text NOT NULL,
  request_hash text NOT NULL,
  status_code int,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, key)
);

-- MOCK object storage used when no S3 bucket is configured (demo/CI). Same Storage interface as S3; private, API-authorised reads only.
CREATE TABLE object_blobs (
  key text PRIMARY KEY,
  content bytea NOT NULL,
  content_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Outbound SMS/email sandbox log (no real messages leave the system)
CREATE TABLE message_outbox (
  id bigserial PRIMARY KEY,
  org_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  recipient_masked text NOT NULL,
  template text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  attempts int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER decisions_append_only BEFORE UPDATE OR DELETE ON claim_decisions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER assessments_append_only BEFORE UPDATE OR DELETE ON claim_assessments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE INDEX audit_resource_idx ON audit_logs (org_id, resource_type, resource_id);

ALTER TABLE ai_agent_runs ADD CONSTRAINT ai_agent_runs_policy_fk FOREIGN KEY (org_id, policy_id) REFERENCES policies(org_id, id) ON DELETE CASCADE;
