# Financial assistant backend

- TypeScript and Hono on Cloudflare Workers, with Supabase PostgreSQL/Auth and Google Gemini.
- Both Wrangler configs enter through `src/index.ts`. HTTP handlers live in `src/routes/`, business logic in `src/lib/`, and SQL migrations in `database/`.
- `POST /api/chat` runs `src/lib/chatGraph.ts`. Receipt OCR, email extraction, and quick-add text still call Gemini directly. The backup bundle is historical.
- Chat approval policy for implementation: reads and explicitly requested writes proceed without approval. Inferred or conditional writes require approval of the concrete proposed action before execution. The current graph records risk without pausing execution. Preserve user scoping and review financial data exposure in prompts, logs, and persistence.
- Run `npm run typecheck` for static validation. Use `npm run dev` for local development. See the report for setup gaps.

## Reports and tasks

- Start with [the report index](docs/reports/README.md) and [the pending work](docs/tasks/README.md).
- For each completed project version, add the next numbered `docs/reports/vNNN.md`, update the report index and relevant task checklists, and keep earlier reports as snapshots. Record shipped changes, checks actually run, and remaining gaps.

## Cloudflare Workers

- Retrieve current [Cloudflare documentation](https://developers.cloudflare.com/workers/) before Workers or binding work, and use the product's `/platform/limits/` page for quotas. Cloudflare also provides a [docs MCP endpoint](https://docs.mcp.cloudflare.com/mcp).
- Use `npx wrangler dev` for local development and `npx wrangler deploy` for deployment. Run `npx wrangler types` after changing bindings in `wrangler.jsonc`.
- Use Wrangler's [Local Explorer](https://developers.cloudflare.com/workers/development-testing/local-explorer/) to inspect local bindings, storage, logs, and traces. The dev server prints its base URL. The API schema is at `/cdn-cgi/local/explorer/api`. Observability queries are read-only SELECT/WITH queries over `spans` and `logs`.
- Consult the [Node.js compatibility reference](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) and [Worker error reference](https://developers.cloudflare.com/workers/observability/errors/) as applicable. For error 1102, check [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
- If using [Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/) or [Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/), consult the product's best practices.
