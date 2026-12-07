# Financial assistant backend

TypeScript and Hono API on Cloudflare Workers, backed by Supabase and Google Gemini.

## Local development

Run `npm ci`, copy `.dev.vars.example` to `.dev.vars`, and fill in the local values. Run `npm run dev` to start Wrangler and `npm run typecheck` for a static check.

## GitHub Actions

The [backend workflow](.github/workflows/backend.yml) checks pull requests and pushes to `main`. Passing chat regression tests and a Wrangler dry run are required before deploying `financial-assistant-backend-dev` with `wrangler.jsonc`. TypeScript checking reports separately while the existing diagnostics are unresolved. The workflow also supports manual runs from `main`.

The workflow uses the GitHub Actions environment named `production` for its existing deployment credentials. Add `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with edit access to `financial-assistant-backend-dev`. Provision `SUPABASE_KEY` and `GEMINI_API_KEY` on that Worker, plus `EMAIL_WEBHOOK_SECRET` and `QUICKADD_KEY` if those features are enabled. `SUPABASE_URL` and `FRONTEND_ORIGIN` come from `wrangler.jsonc`. Confirm those values point to the intended services before deploying. See the [Cloudflare CI setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) and [Worker secrets documentation](https://developers.cloudflare.com/workers/configuration/secrets/).

## Supabase migrations and seeds

The SQL under `database/` consists of incremental scripts that depend on a pre-existing schema. Recover the base schema and confirm the target database's migration history before adopting versioned files under `supabase/migrations/`. Test the resulting history against a fresh disposable database and a representative upgrade database. Compare the linked migration list with the target before enabling automation. Follow the [Supabase migration guide](https://supabase.com/docs/guides/deployment/database-migrations).

Once that history is verified, set the `production` environment variables `DEPLOY_SUPABASE=true`, `SUPABASE_PROJECT_REF` to the project used by the dev Worker, and `SUPABASE_CLI_VERSION` to the CLI version used for verification. Add the environment secrets `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. With this setup, the workflow links to the project and applies pending migrations before deploying the Worker. Use schema changes compatible with the currently deployed Worker because the Worker and database update in separate operations.

If reviewed, repeatable reference data is required on the deployment target, commit it as `supabase/seed.sql` and manually run the workflow from `main` with `include_seed` selected. The standard push workflow applies migrations without seeds. Load synthetic Auth users and financial fixtures only in disposable databases. [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-db-push)
