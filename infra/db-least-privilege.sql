-- Least-privilege runtime role for InsureCore (Assessment 14: restricted database access).
-- Run ONCE as the database owner AFTER `npm run migrate`, e.g.:
--   psql "$OWNER_DATABASE_URL" -v app_password="'<strong password>'" -f infra/db-least-privilege.sql
-- Then give the API/worker a DATABASE_URL that logs in as insurecore_app; keep the owner URL only for migrations.
-- The runtime role cannot run DDL, cannot change or delete audit history, decisions or assessments, and cannot truncate anything.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'insurecore_app') THEN CREATE ROLE insurecore_app LOGIN; END IF;
END $$;
ALTER ROLE insurecore_app WITH LOGIN PASSWORD :app_password NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO insurecore_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO insurecore_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO insurecore_app;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM insurecore_app;
-- append-only history: insert + read only (triggers also block UPDATE/DELETE for every role)
REVOKE UPDATE, DELETE ON audit_logs, claim_decisions, claim_assessments FROM insurecore_app;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM insurecore_app;
