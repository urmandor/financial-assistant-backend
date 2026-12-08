import { Hono } from "hono";
import { invokeChatGraph } from "../lib/chatGraph";
import { adjustmentReceipt, findAdjustmentRequest } from "../lib/chatAdjustmentRequest";
import { beginChatRequest, CHAT_REQUEST_KEY, chatRequestFingerprint, finishChatRequest, updateChatRequestExecution } from "../lib/chatRequest";
import { invalidateUserCache } from "../lib/userCache";
import { buildChatHistory } from "../lib/chatHistory";
import { getGenAI } from "../lib/gemini";
import { isSubrequestError, RequestBudget } from "../lib/requestBudget";
import { getSupabase } from "../lib/supabase";
import { AppEnv } from "../types";

const chat = new Hono<AppEnv>();

const MAX_CHAT_MODEL_ATTEMPTS = 12;

const LIMIT_REPLY =
  "I reached this request’s lookup limit before I could finish. Check any intended changes before repeating the request.";

chat.post("/", async (c) => {
  const budget = new RequestBudget(undefined, MAX_CHAT_MODEL_ATTEMPTS);
  try {
    return await handleChat(c, budget);
  } finally {
    console.log(JSON.stringify({ route: "chat", ...budget.usage() }));
  }
});

async function handleChat(c: any, budget: RequestBudget) {
  const tStart = Date.now();
  const key = c.req.header("Idempotency-Key");
  let releaseBeforeWrite: (() => Promise<boolean>) | undefined;
  let beforeWrite: (() => Promise<void>) | undefined;
  try {
    const token = c.get("token");
    const userId = c.get("userId");
    const supabase = getSupabase(c.env, token, budget);
    const body = await c.req.json();
    const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
    if (!rawMessage) {
      return c.json({ error: "message is required" }, 400);
    }

    const { history, message: userMessage } = buildChatHistory(body.history, rawMessage);
    if (key !== undefined && !CHAT_REQUEST_KEY.test(key)) {
      return c.json({ error: "Idempotency-Key must be a UUID v4" }, 400);
    }
    const chatRequest = key ? {
      id: key.toLowerCase(),
      fingerprint: await chatRequestFingerprint(userMessage, history),
    } : undefined;
    const executionId = chatRequest ? crypto.randomUUID() : undefined;
    if (chatRequest) {
      const previous = await beginChatRequest(supabase, chatRequest, executionId!);
      if (previous.status === "conflict") {
        return c.json({ error: "This idempotency key belongs to a different request." }, 409);
      }
      if (previous.status === "unavailable") {
        return c.json({ error: "Cannot check the chat request. Retry with the same idempotency key." }, 503);
      }
      if (previous.status === "completed") return c.json({ reply: previous.reply });
      if (previous.status === "pending") {
        const adjustment = await findAdjustmentRequest(supabase, chatRequest);
        if (adjustment.status === "found") {
          invalidateUserCache(userId);
          return c.json({ reply: adjustmentReceipt(adjustment.rows) });
        }
        if (adjustment.status === "conflict") {
          return c.json({ error: "This idempotency key belongs to a different request." }, 409);
        }
        c.header("Retry-After", "2");
        return c.json({
          status: "pending",
          reply: "This request is still running or its outcome is unknown. Check again with the same idempotency key.",
        }, 202);
      }
    }
    if (chatRequest && executionId) {
      releaseBeforeWrite = () => updateChatRequestExecution(supabase, "release_chat_request", chatRequest.id, executionId);
      beforeWrite = async () => {
        // From here on, only receipt recovery is safe.
        if (!await updateChatRequestExecution(supabase, "mark_chat_request_write", chatRequest.id, executionId)) {
          throw new Error("Cannot confirm chat write ownership");
        }
        releaseBeforeWrite = undefined;
      };
    }
    const genai = getGenAI(c.env.GEMINI_API_KEY);
    const now = new Date();

    const tGraph = Date.now();
    const finalState = await invokeChatGraph(
      { userMessage, history },
      { supabase, genai, userId, now, budget, chatRequest, beforeWrite }
    );
    const graph_ms = Date.now() - tGraph;

    if (finalState.errorStatus) {
      if (finalState.errorStatus >= 500 && await releaseBeforeWrite?.()) {
        return c.json({ error: "Chat stopped before any write. Retry with the same idempotency key." }, 503);
      }
      return c.json({ error: finalState.errorMessage ?? "Internal server error" }, finalState.errorStatus);
    }

    console.log(
      JSON.stringify({
        route: "chat_plan",
        total_ms: Date.now() - tStart,
        graph_ms,
        timings: finalState.timings ?? {},
        intents: finalState.routePlan?.intents,
        domains: finalState.requiredDomains,
        scope: finalState.scopeWindow?.kind,
        confidence: finalState.routePlan?.confidence,
        approvalReasons: finalState.approvalEvaluation?.reasons ?? [],
      })
    );

    const reply = finalState.reply ?? "";
    if (chatRequest && !await finishChatRequest(supabase, chatRequest.id, executionId!, reply)) {
      return c.json({ error: "Cannot confirm the saved chat reply. Retry with the same idempotency key." }, 503);
    }
    return c.json({ reply });
  } catch (err) {
    console.error("Chat execution error");
    if (key) {
      const released = await releaseBeforeWrite?.();
      const error = released ? "Chat stopped before any write. Retry with the same idempotency key."
        : "The chat outcome is unconfirmed. Retry with the same idempotency key.";
      return c.json({ error }, 503);
    }
    if (isSubrequestError(err)) return c.json({ reply: LIMIT_REPLY });
    return c.json({ error: "Internal server error" }, 500);
  }
}

export default chat;
