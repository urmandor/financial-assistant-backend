# Setup and verification

## Deployment

- [x] Add GitHub Actions verification and target `financial-assistant-backend-dev` for Cloudflare deployments.
- [x] Add opt-in Supabase migration deployment and manual seed support.
- [ ] Confirm the GitHub deployment token can edit `financial-assistant-backend-dev` and verify its GitHub Actions deployment.
- [ ] Verify the versioned Supabase migration history and reviewed seed data before enabling database deployment.

## Database setup

- [ ] Locate the Supabase base schema and document the exact order for provisioning and applying migrations.
- [ ] Document required extensions, database functions and RPCs, triggers, indexes, constraints, grants, and RLS policies. Identify which migration creates or updates each dependency.
- [ ] Document how to load synthetic test seed data, including two Auth users and user-owned financial records for isolation checks.
- [ ] Provision a clean disposable Supabase database using only the documented steps. Verify the expected schema, grants, RLS, and seed data are present. Document any step missing from the instructions and rerun from a clean database.
- [ ] Apply the migrations to a disposable copy of a representative existing database. Compare before and after record counts, balances, ownership, and relationships. Account for expected backfills or transformations and verify there is no unintended data loss or corruption.

## Backend integration verification

- [ ] Reconcile environment templates with live binding names and document how the production Wrangler config is selected.
- [ ] Run the TypeScript check. Record the exact command and result.
- [ ] With a disposable database and test model credentials, exercise the backend through its HTTP entry points. Verify authentication, finance reads and writes, and user isolation with two users.
- [ ] Verify graph-backed chat and direct Gemini intake, including receipt OCR, email extraction, and quick-add. Check response contracts, stored outcomes, and representative failure paths.
- [ ] As thread and approval support lands, verify persisted history, pending approvals without side effects, approved resume, duplicate resume handling, and rejection of cross-user access through the API.
- [ ] Review the frontend checkout to verify chat request and reply handling, clarification, and the pending-approval flow.

## Version reporting

- [ ] Update the next numbered report with schema changes, migration order or prerequisites that changed, and clean-provision and upgrade verification results.
- [ ] Record backend checks actually run, including commands, environment, outcomes, and gaps. Update the report index and mark tasks complete when their verification succeeds.
