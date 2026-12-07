# Chat approval and resume

## Approval policy

- Reads, lookups, analysis, simulations, and deterministic calculations proceed without approval.
- Explicit, unconditional, sufficiently specified writes proceed once the target is resolved. “Delete my last transaction” and “Delete my goal for Thailand” qualify. Amount, batch size, and destructiveness alone do not require approval.
- Ask for clarification when intent, a required parameter, or the target is ambiguous. Reject unrelated or unauthorised calls. Present only concrete changes for approval.
- Inferred or conditional writes require approval of the specific proposal. For “Analyze my budget for the next year and set a goal for an international vacation if the budget allows,” run the analysis first. If the condition is met, propose the goal with its material assumptions and wait for approval. If the condition fails or cannot be evaluated, explain why and leave the write unexecuted.
- In mixed requests, execute explicitly authorised actions and complete the reads needed to inform proposals. Hold inferred or conditional writes pending approval. Hold dependent actions until their prerequisite mutations succeed.

## Authorisation and gating

- [ ] Evaluate authorisation for each proposed write against the actual request. Verify the policy examples, a mixed batch, and a dependent action blocked by a pending, rejected, or failed prerequisite.
- [ ] Validate calls before approval evaluation and gate pending writes before dispatch or bulk grouping. Verify that pending writes have no side effects.
- [ ] Refresh affected financial context after committed writes before dependent reads or analysis.

## Persist threads and history

- [ ] Add database-backed, user-owned chat threads with stable IDs and ordered message history. Protect thread and message access with Supabase RLS. Define retention for financial content.
- [ ] Have the chat API return a thread ID for new chats and accept it for later turns. Load canonical history from the database and persist user and assistant turns. Define how existing clients transition from sending history and verify the contract against the frontend.
- [ ] Verify history survives worker restarts and concurrent requests cannot lose or duplicate turns. Verify one user cannot load or append to another user's thread.

## Approval state and client contract

- [ ] Define pending approval, approval, rejection, expiration, invalidation, and resume responses. Keep approval lifecycle status separate from mutation execution outcomes.
- [ ] Store each pending proposal against its user and thread ID with stable action IDs, exact validated arguments, and relevant conditions. Keep live clients and SDK sessions out of persisted data.
- [ ] Show the user the proposed changes, material impact, and reason for approval. Accept the approval ID and decision from the client and load the exact proposed actions from the server-side record.

## Resume and recovery

- [ ] Validate ownership, thread association, lifecycle status, and expiration before resume. An approval authorises one fixed set of actions. A retry may recover that execution using the same approval and operation IDs.
- [ ] Preserve confirmed outcomes and process only eligible remaining actions. Verify partial completion, concurrent or duplicate resumes, and rejection of a pending action after an independent write has committed.
- [ ] Recheck targets, business invariants, and material conditions before each eligible write. Invalidate a changed proposal and seek fresh approval before executing the revised action. Treat expired, rejected, and invalidated approval records as ineligible for execution.
- [ ] Follow the [mutation resume and recovery tasks](../chat-reliability/tasks.md#make-mutations-safe-to-resume) for exact arguments, database-enforced idempotency, and checkpoint failure recovery.

## Conditional financial proposals

- [ ] Use a read-only budget or plan preview to evaluate affordability and projected impact. Include the analysis, proposed change, and material assumptions in the approval prompt.
- [ ] Revalidate material conditions before executing an approved conditional write. Verify the mutation stays unexecuted if the condition becomes false or cannot be evaluated.
