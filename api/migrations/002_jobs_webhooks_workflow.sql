-- A07/A08: failed-job ledger, webhook dedupe, notification delivery leases, workflow rule constraints
CREATE TABLE failed_jobs (
  id bigserial PRIMARY KEY,
  queue text NOT NULL,
  job_id text NOT NULL,
  name text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  error text NOT NULL,
  attempts integer NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  replayed_at timestamptz,
  UNIQUE (queue, job_id)
);

CREATE TABLE webhook_events (
  provider text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

ALTER TABLE notifications
  ADD COLUMN delivery_claimed_at timestamptz,
  ADD COLUMN delivery_attempts integer NOT NULL DEFAULT 0;

