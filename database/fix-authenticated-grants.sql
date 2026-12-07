-- ==============================================================================
-- Fix: Grant table, schema, and sequence privileges to the `authenticated` role
-- ==============================================================================
-- PostgreSQL checks table-level GRANT privileges before evaluating RLS policies.
-- Run this in the Supabase SQL Editor to resolve:
--   42501: permission denied for table transactions
-- Row-Level Security (auth.uid() = user_id) still enforces strict per-user isolation.
-- ==============================================================================

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated;
