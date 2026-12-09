# Chat execution reliability

## Validate before approval and execution

- [x] Use a shared dispatcher validation step to check each proposed call against the current turn's execution allowlist and argument schema before approval evaluation. Reject malformed arguments, unknown tools, and disallowed tools. Use an empty allowlist whenever tools are disabled.
- [x] Validate every call individually, including calls in parallel batches, before grouping any calls into bulk writes. Keep ownership, target resolution, and business invariants in the domain handlers.

## Record and report outcomes

- [x] Give every tool call a structured result with its call ID, tool name, and one status: `success`, `failed`, `skipped`, or `rejected`. Include an appropriate result or reason. Apply the same contract to reads and mutations, with one outcome per call even in a bulk write. See the [v012 report](../../reports/v012.md).
- [x] Return a usable partial reply when an all-read batch executes some calls, skips others, and ends the loop. Verify the reply identifies skipped work.
- [ ] Ground mutation receipts and final chat replies in confirmed outcomes. Verify failed, skipped, rejected, and unconfirmed mutations cannot be reported as successful. Treat an uncertain write as unresolved until reconciled.
  - [x] Generate partial mutation receipts from confirmed outcomes and verify a mixed success and failure batch bypasses model confirmation.

## Cache reads and invalidate after writes

- [ ] Keep chat caching simple for hundreds of users. Reuse lazy-loaded domain data and successful tool results within the request. Reuse the existing per-user metadata cache for cross-request domain reads where it already fits.
- [x] Key read-tool reuse by tool name, normalized arguments, and relevant scope. Keep any cross-request data scoped to the authenticated user and relevant access context. Verify different users and date windows cannot share results.
- [ ] After a committed mutation, clear the request's affected read results and invalidate the user's existing metadata cache as needed. Apply this to successful writes in partial batches and reconciled writes. Prefer clearing the user's cached metadata over maintaining a detailed dependency map. Verify post-write reads fetch current data.

## Make mutations safe to resume

Chat requests can carry a client request key to replay a saved reply across invocations. Standalone adjustment batches can recover a committed receipt even when the Worker has not saved the reply. Other interrupted writes are held pending. See the [v009 report](../../reports/v009.md) for verification and remaining scope.

- [ ] On resume, execute the exact previously approved tool names and validated arguments from the pending record. Recheck ownership and current domain constraints. Require fresh approval if the action must change.
- [ ] Give each mutation a stable operation ID with database-enforced uniqueness. Commit the financial write and durable execution outcome in one database transaction, or use an equivalent database-enforced idempotency mechanism. A Supabase PostgreSQL RPC is one implementation option. Verify retries and concurrent resumes cannot duplicate writes, including members of bulk batches.
- [ ] Recover committed outcomes from the database independently of graph checkpoints. Verify that if a write commits and checkpoint persistence fails, retry returns the recorded outcome and invalidates affected caches without reapplying the write.

## Bound tool loops and retries

- [x] Release a keyed chat claim after a failure before write dispatch. Verify the same request can retry and a request with possible writes stays protected. See the [v011 report](../../reports/v011.md).

- [x] Enforce a hard per-invocation limit on model and tool steps. Verify repeated identical calls and alternating tool calls stop within that limit and return a useful reply, including when cached reads consume no subrequests.
- [ ] Bound automatic attempts to retry or resume a mutation. Reuse the original operation ID across attempts, and reconcile an uncertain outcome against the durable database record before attempting another write. Verify that concurrent resumes, repeated failures, and checkpoint loss cannot duplicate the mutation or retry indefinitely. When attempts are exhausted, report the last confirmed outcome or that it remains unresolved.

## Keep logs useful

- [ ] Audit financial data in chat logs. Replace raw tool arguments with the minimum fields needed to diagnose execution and verify ordinary request logs still show timing and outcomes.
