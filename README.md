# Financial assistant backend

TypeScript and Hono API on Cloudflare Workers, backed by Supabase and Google Gemini.

## Local development

Run `npm ci`, copy `.dev.vars.example` to `.dev.vars`, and fill in the local values. Run `npm run dev` to start Wrangler and `npm run typecheck` for a static check.

[Live dev chat smoke test](docs/tasks/setup-verification/tasks.md#live-dev-chat-smoke-test) covers sign-in, a greeting against the deployed Worker, and the browser history check.

## GitHub Actions

The [backend workflow](.github/workflows/backend.yml) checks pull requests and pushes to `main`. Passing chat regression tests and a Wrangler dry run are required before deploying `financial-assistant-backend-dev` with `wrangler.jsonc`. TypeScript checking reports separately while the existing diagnostics are unresolved. The workflow also supports manual runs from `main`.

The workflow uses the GitHub Actions environment named `production` for its existing deployment credentials. Add `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with edit access to `financial-assistant-backend-dev`. Provision `SUPABASE_KEY` and `GEMINI_API_KEY` on that Worker, plus `EMAIL_WEBHOOK_SECRET` and `QUICKADD_KEY` if those features are enabled. `SUPABASE_URL` and `FRONTEND_ORIGIN` come from `wrangler.jsonc`. Confirm those values point to the intended services before deploying. See the [Cloudflare CI setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) and [Worker secrets documentation](https://developers.cloudflare.com/workers/configuration/secrets/).

## Chat request retries

For every new message sent to `POST /api/chat`, generate a UUID v4 with `crypto.randomUUID()` and send it in the optional `Idempotency-Key` header. Retain that key and the original request body together until the request finishes. A retry sends the same key, message, and history. A new user message gets a new key.

- `200 OK` returns the chat reply. A completed retry returns the saved reply.
- `202 Accepted` with `status: "pending"` means the original request is still running or its outcome is unknown. Keep the original key and body if checking again. An interrupted write may remain unresolved.
- `409 Conflict` means the key already belongs to a different message or history.
- `503 Service Unavailable` means the request or reply could not be confirmed. Retry with the same key and body.

Keys work for ordinary chat and all existing tool selections. The Worker allows one execution per signed-in user and key. A standalone adjustment can recover its transaction receipt even if the Worker exits before saving the chat reply. Other interrupted writes with unknown outcomes remain pending so a retry cannot repeat them.

## Supabase migrations and seeds

The SQL under `database/` consists of incremental scripts that depend on a pre-existing schema. The versioned history under `supabase/migrations/` starts with the exported baseline and then adds the atomic adjustment RPC. Apply both files to a fresh disposable Supabase project to verify provisioning. On the existing source project, compare its live schema and migration history with the baseline before marking the baseline version as applied. Verify that only the adjustment RPC migration is pending there before enabling automation. Follow the [Supabase migration guide](https://supabase.com/docs/guides/deployment/database-migrations).

For a hosted schema export, configure the GitHub environment `supabase-baseline` with the variable `SUPABASE_PROJECT_REF` and secrets `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. Run **Export Supabase schema** from `main` and download the `supabase-baseline` artifact for review. The export leaves migration history intact.

Once that history is verified, set the `production` environment variables `DEPLOY_SUPABASE=true`, `SUPABASE_PROJECT_REF` to the project used by the dev Worker, and `SUPABASE_CLI_VERSION` to the CLI version used for verification. Add the environment secrets `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. With this setup, the workflow links to the project and applies pending migrations before deploying the Worker. Use schema changes compatible with the currently deployed Worker because the Worker and database update in separate operations.

If reviewed, repeatable reference data is required on the deployment target, commit it as `supabase/seed.sql` and manually run the workflow from `main` with `include_seed` selected. The standard push workflow applies migrations without seeds. Load synthetic Auth users and financial fixtures only in disposable databases. [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-db-push)
