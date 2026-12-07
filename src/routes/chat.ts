import { Hono } from "hono";
import { invokeChatGraph } from "../lib/chatGraph";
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
  try {
    const token = c.get("token");
    const userId = c.get("userId");
    const supabase = getSupabase(c.env, token, budget);
    const genai = getGenAI(c.env.GEMINI_API_KEY);
    const body = await c.req.json();
    const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
    if (!rawMessage) {
      return c.json({ error: "message is required" }, 400);
    }

    const { history, message: userMessage } = buildChatHistory(body.history, rawMessage);
    const now = new Date();

    const tGraph = Date.now();
    const finalState = await invokeChatGraph(
      { userMessage, history },
      { supabase, genai, userId, now, budget }
    );
    const graph_ms = Date.now() - tGraph;

    if (finalState.errorStatus) {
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

    return c.json({ reply: finalState.reply ?? "" });
  } catch (err) {
    console.error("Chat execution error");
    if (isSubrequestError(err)) return c.json({ reply: LIMIT_REPLY });
    return c.json({ error: "Internal server error" }, 500);
  }
}

export default chat;
