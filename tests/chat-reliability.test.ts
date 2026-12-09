import assert from "node:assert/strict";
import test from "node:test";
import { invokeChatGraph } from "../src/lib/chatGraph";
import { validateChatToolCalls } from "../src/lib/chatToolValidation";
import { RequestBudget } from "../src/lib/requestBudget";
import { executeChatToolCalls } from "../src/lib/toolExecutor";
import { buildToolset } from "../src/lib/toolRegistry";

test("mixed calls are checked individually against the offered declarations", () => {
  const calls = [
    { name: "set_escalation_rule", args: { assumption_key: "rent", escalation_pct: 5, trigger_month: 1 } },
    { name: "set_escalation_rule", args: { assumption_key: "rent", escalation_pct: "5", trigger_month: 1 } },
    { name: "log_transaction", args: { amount: 100 } },
    { name: "unknown_tool" },
    { name: "set_escalation_rule", args: { assumption_key: "rent", escalation_pct: 2, trigger_month: 6 } },
  ];
  const { valid, rejected } = validateChatToolCalls(calls, buildToolset(["plan_op"]), 2);
  assert.deepEqual(valid.map((call) => call.callId), ["2:1", "2:5"]);
  assert.deepEqual(rejected.map((call) => call.reason), [
    "invalid_arguments", "tool_not_allowed", "tool_not_allowed",
  ]);
});

test("a greeting cannot dispatch a tool even when the model returns one", async () => {
  const budget = new RequestBudget();
  const state = await invokeChatGraph({ userMessage: "hi", history: [] }, {
    userId: "test-user",
    budget,
    now: new Date("2026-12-07T00:00:00Z"),
    supabase: {
      from() { assert.fail("A rejected call reached Supabase"); },
      rpc() { assert.fail("A rejected call reached Supabase"); },
    },
    genai: {
      chats: {
        create({ config }) {
          assert.deepEqual(config.tools, []);
          return { sendMessage: async () => ({
            functionCalls: [{ name: "log_transaction", args: { amount: 100 } }],
          }) };
        },
      },
    },
  });
  assert.match(state.reply, /couldn't run 1/);
  assert.equal(state.toolOutcomes[0].status, "rejected");
  assert.equal(state.approvalEvaluation, undefined);
});

test("a budget-limited read batch returns results and names skipped work", async () => {
  const budget = new RequestBudget(5);
  const query = {
    select: () => query,
    gte: () => query,
    lt: () => query,
    order: () => query,
    limit: () => {
      budget.hit("supabase:transactions");
      return Promise.resolve({ data: [{ amount: 500, kind: "expense", category: "Food", merchant: "Store" }] });
    },
  };
  const result = await executeChatToolCalls({
    supabase: { from: () => query },
    genai: { models: { generateContent: async () => ({ text: "You spent PKR 500." }) } },
    now: new Date("2026-12-07T00:00:00Z"),
    budget,
    chatData: {},
    userMessage: "Show my spending and plan.",
    functionCalls: [
      { name: "get_spending_breakdown", callId: "1:1", args: { compare_previous: false } },
      { name: "sum_plan", callId: "1:2", args: { from_month: "2026-12-01", to_month: "2026-12-01" } },
    ],
    skipFinalAnswer: true,
  });
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["success", "skipped"]);
  assert.match(result.reply, /PKR 500/);
  assert.match(result.reply, /sum plan/);
});
test("read memoization canonicalizes argument order and separates scopes", async () => {
  let queries = 0;
  const query = {
    select: () => query,
    gte: () => query,
    lt: () => query,
    order: () => query,
    limit: () => {
      queries++;
      return Promise.resolve({ data: [] });
    },
  };
  const readResults = new Map();
  const common = {
    supabase: { from: () => query },
    genai: {},
    now: new Date("2026-12-07T00:00:00Z"),
    budget: new RequestBudget(),
    chatData: {},
    userMessage: "Show spending.",
    skipFinalAnswer: true,
    readResults,
  };
  const call = (callId: string, args: Record<string, unknown>) => ({ name: "get_spending_breakdown", callId, args });
  const args = { compare_previous: false, from: "2026-12-01" };
  await executeChatToolCalls({
    ...common,
    readScope: "user-a:december",
    functionCalls: [call("1:1", args), call("1:2", { from: args.from, compare_previous: false })],
  });
  assert.equal(queries, 1);
  await executeChatToolCalls({ ...common, readScope: "user-a:november", functionCalls: [call("2:1", args)] });
  await executeChatToolCalls({ ...common, readScope: "user-b:december", functionCalls: [call("3:1", args)] });
  assert.equal(queries, 3);
});

test("the chat model attempt limit rejects further provider attempts", () => {
  const budget = new RequestBudget(45, 2);
  budget.hit("gemini");
  budget.hit("gemini");
  assert.throws(() => budget.hit("gemini"), /model attempt limit/);
  budget.hit("supabase:transactions");
  assert.equal(budget.count, 3);
});
test("an ambiguous bulk escalation response produces one outcome per call without replay", async () => {
  let inserts = 0;
  const result = await executeChatToolCalls({
    supabase: {
      from(table: string) {
        assert.equal(table, "escalation_rules");
        return {
          insert() {
            inserts++;
            throw new Error("connection dropped after sending the write");
          },
        };
      },
    },
    genai: {},
    now: new Date("2026-12-07T00:00:00Z"),
    budget: new RequestBudget(10),
    chatData: {},
    userMessage: "Set two escalation rules.",
    functionCalls: [1, 2].map((triggerMonth) => ({
      name: "set_escalation_rule",
      callId: "1:" + triggerMonth,
      args: { assumption_key: "rent", escalation_pct: 5, trigger_month: triggerMonth },
    })),
  });
  assert.equal(inserts, 1);
  assert.deepEqual(result.outcomes.map((outcome) => outcome.status), ["failed", "failed"]);
  assert.match(result.reply, /couldn't confirm/);
});
test("a partial mutation receipt confirms only the successful call", async () => {
  let summaries = 0;
  const result = await executeChatToolCalls({
    supabase: {
      from(table: string) {
        if (table === "assumptions") {
          return { delete: () => ({ eq: async () => ({ error: { message: "database rejected removal" } }) }) };
        }
        assert.equal(table, "budgets");
        return { upsert: () => ({ select: () => ({ single: async () => ({ error: null }) }) }) };
      },
    },
    genai: { models: { generateContent() { summaries++; return { text: "Both changes were made." }; } } },
    now: new Date("2026-12-07T00:00:00Z"),
    budget: new RequestBudget(10),
    chatData: {},
    userMessage: "Set a food budget and remove an assumption.",
    functionCalls: [
      { name: "set_budget", callId: "1:1", args: { category: "Food", monthly_limit: 500 } },
      { name: "remove_assumption", callId: "1:2", args: { key: "missing" } },
    ],
  });
  assert.deepEqual(result.outcomes.map(({ callId, status }) => [callId, status]), [
    ["1:1", "success"], ["1:2", "failed"],
  ]);
  assert.match(result.reply, /set budget: done/);
  assert.doesNotMatch(result.reply, /remove assumption: done/);
  assert.match(result.reply, /database rejected removal/);
  assert.equal(summaries, 0);
});

test("alternating cached reads stop when the graph disables tools", async () => {
  let modelSteps = 0;
  let queries = 0;
  const query = {
    select: () => query,
    gte: () => query,
    lt: () => query,
    order: () => query,
    limit: () => {
      queries++;
      return Promise.resolve({ data: [{ amount: 500, kind: "expense", category: "Food", merchant: "Store" }] });
    },
  };
  const state = await invokeChatGraph({ userMessage: "Show my spending.", history: [] }, {
    userId: "loop-test-user",
    budget: new RequestBudget(),
    now: new Date("2026-12-07T00:00:00Z"),
    supabase: {
      rpc: async () => ({ data: {} }),
      from: (table: string) => {
        assert.equal(table, "transactions");
        return query;
      },
    },
    genai: {
      models: { generateContent: async () => ({ text: '{"intents":["analysis"],"confidence":1}' }) },
      chats: {
        create({ config: initialConfig }) {
          return {
            sendMessage: async ({ config = initialConfig }) => {
              modelSteps++;
              assert.equal(config.tools.length > 0, modelSteps < 5);
              return {
                functionCalls: [{
                  name: "get_spending_breakdown",
                  args: { compare_previous: false, from: modelSteps % 2 ? "2026-12-01" : "2026-12-02" },
                }],
              };
            },
          };
        },
      },
    },
  });
  assert.equal(modelSteps, 5);
  assert.equal(queries, 2);
  assert.deepEqual(state.toolOutcomes.map((outcome) => outcome.status), [
    "success", "success", "success", "success", "rejected",
  ]);
  assert.match(state.reply, /PKR 500/);
});
test("a chat adjustment batch uses one replacement RPC and returns committed ranges", async () => {
  const { bulkSetAdjustments } = await import("../src/lib/chatBulk");
  const calls = [
    { name: "set_adjustment", args: { assumption_key: "rent", mode: "pause", start_month: "2026-11-01" } },
    { name: "set_adjustment", args: { assumption_key: "rent", mode: "delta", value: -500, start_month: "2026-12-01" } },
  ];
  let requests = 0;
  const supabase = {
    from() { assert.fail("The adjustment path must use a single RPC"); },
    async rpc(name, { p_rows, p_operation_id }) {
      requests++;
      assert.equal(name, "execute_chat_adjustment_operation");
      assert.match(p_operation_id, /^[0-9a-f-]{36}$/);
      assert.equal(p_rows.length, 2);
      assert.equal(p_rows[0].end_month, "2027-01-01");
      assert.ok(p_rows.every((row) => !Object.hasOwn(row, "user_id")));
      return { data: p_rows, error: null };
    },
  };
  const result = await bulkSetAdjustments(supabase, calls, [{ key: "rent", end_month: "2027-01-01" }]);
  assert.equal(requests, 1);
  assert.deepEqual(result.outputs.get(calls[0]).output.adjustments_now_on_item.map(({ mode }) => mode), ["pause", "delta"]);

  const failure = await bulkSetAdjustments({
    ...supabase,
    rpc: async () => ({ data: null, error: { message: "constraint violation" }, status: 409 }),
  }, calls, []);
  assert.equal(failure.outputs.size, 0);
  assert.equal(failure.error, "adjustment_write_rejected");
});
test("lost adjustment response is recovered from the durable outcome without a second write", async () => {
  const { bulkSetAdjustments } = await import("../src/lib/chatBulk");
  const call = { name: "set_adjustment", args: { assumption_key: "rent", mode: "pause", start_month: "2026-12-01" } };
  let recordedId: string;
  let committedRows: unknown[];
  const calls: string[] = [];
  const result = await bulkSetAdjustments({
    async rpc(name, args) {
      calls.push(name);
      if (name === "execute_chat_adjustment_operation") {
        recordedId = args.p_operation_id;
        committedRows = args.p_rows;
        throw new Error("connection lost after commit");
      }
      assert.equal(args.p_operation_id, recordedId);
      return { data: committedRows, error: null };
    },
  }, [call], []);
  assert.deepEqual(calls, ["execute_chat_adjustment_operation", "get_chat_adjustment_operation"]);
  assert.equal(result.outputs.get(call).output.success, true);
});

test("an unresolved adjustment is reconciled before replay and stops after two write attempts", async () => {
  const { bulkSetAdjustments } = await import("../src/lib/chatBulk");
  const call = { name: "set_adjustment", args: { assumption_key: "rent", mode: "pause", start_month: "2026-12-01" } };
  const requests: Array<{ name: string; id: string }> = [];
  const result = await bulkSetAdjustments({
    async rpc(name, args) {
      requests.push({ name, id: args.p_operation_id });
      if (name === "get_chat_adjustment_operation") return { data: null };
      return { error: { message: "gateway timeout" }, status: 504 };
    },
  }, [call], []);
  assert.deepEqual(requests.map(({ name }) => name), [
    "execute_chat_adjustment_operation", "get_chat_adjustment_operation",
    "execute_chat_adjustment_operation", "get_chat_adjustment_operation",
  ]);
  assert.equal(new Set(requests.map(({ id }) => id)).size, 1);
  assert.equal(result.outputs.size, 0);
  assert.equal(result.error, "unconfirmed_adjustment_write");
});
test("POST /api/chat replays completed general requests and recovers pending adjustments", async (context) => {
  const { Hono } = await import("hono");
  const { default: chat } = await import("../src/routes/chat");
  const { chatRequestFingerprint } = await import("../src/lib/chatRequest");
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", "test-adjustments-user");
    c.set("token", "test-access-token");
    await next();
  });
  app.route("/api/chat", chat);

  const id = "f5efb8d0-9f3a-4ae4-bc2e-40fff0d553a1";
  const requestMessage = "Set January rent to 12000";
  const fingerprint = await chatRequestFingerprint(requestMessage, []);
  let status = "completed";
  let adjustmentCommitted = true;
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, "example.supabase.co");
    const args = JSON.parse(init.body);
    assert.equal(args.p_request_id ?? args.p_operation_id, id);
    if (status === "unavailable") return Response.json({ code: "PGRST202" }, { status: 404 });
    if (args.p_request_hash !== fingerprint) return Response.json({ code: "PT409" }, { status: 409 });
    if (url.pathname.endsWith("/begin_chat_request")) return Response.json({ status, reply: "Original reply" });
    assert.equal(url.pathname, "/rest/v1/rpc/get_chat_adjustment_request");
    return Response.json(adjustmentCommitted ? [{
      assumption_key: "rent", mode: "override", value: 12000,
      start_month: "2027-01-01", end_month: "2027-01-01",
    }] : null);
  });
  const request = (message: string, key: string = id) => app.request("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ message }),
  }, { SUPABASE_URL: "https://example.supabase.co", SUPABASE_KEY: "test-key" });
  const replay = await request(requestMessage);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).reply, "Original reply");
  assert.equal((await request("Set January rent to 13000")).status, 409);
  assert.equal((await request(requestMessage, "bad-key")).status, 400);
  status = "pending";
  assert.match((await (await request(requestMessage)).json()).reply, /12,000/);
  adjustmentCommitted = false;
  const pending = await request(requestMessage);
  assert.equal(pending.status, 202);
  assert.equal((await pending.json()).status, "pending");
  status = "unavailable";
  assert.equal((await request(requestMessage)).status, 503);
});

test("a pre-write failure releases the key, then concurrent retries execute once and replay", async (context) => {
  const { Hono } = await import("hono");
  const { default: chat } = await import("../src/routes/chat");
  let executionId: string;
  let savedReply: string;
  let modelCalls = 0;
  const modelStarted = Promise.withResolvers<void>();
  const finishModel = Promise.withResolvers<void>();
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("userId", "test-general-chat-user");
    c.set("token", "test-access-token");
    await next();
  });
  app.route("/api/chat", chat);
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "example.supabase.co") {
      modelCalls++;
      if (modelCalls === 1) return Response.json({ error: { code: 400, message: "test model failure" } }, { status: 400 });
      modelStarted.resolve();
      await finishModel.promise;
      return Response.json({ candidates: [{
        content: { role: "model", parts: [{ text: "Hi, how can I help?" }] },
        finishReason: "STOP",
      }] });
    }
    const args = JSON.parse(init.body);
    if (url.pathname.endsWith("/begin_chat_request")) {
      if (savedReply) return Response.json({ status: "completed", reply: savedReply });
      if (executionId) return Response.json({ status: "pending" });
      executionId = args.p_execution_id;
      return Response.json({ status: "started" });
    }
    if (url.pathname.endsWith("/get_chat_adjustment_request")) return Response.json(null);
    if (url.pathname.endsWith("/release_chat_request")) {
      assert.equal(args.p_execution_id, executionId);
      executionId = undefined;
      return Response.json(true);
    }
    assert.equal(url.pathname, "/rest/v1/rpc/finish_chat_request");
    assert.equal(args.p_execution_id, executionId);
    savedReply = args.p_reply;
    return Response.json(true);
  });
  const request = () => app.request("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "385f0493-a0e3-4db8-b74d-c47e6514f12f",
    },
    body: JSON.stringify({ message: "hi" }),
  }, { SUPABASE_URL: "https://example.supabase.co", SUPABASE_KEY: "test-key", GEMINI_API_KEY: "test-gemini-key" });

  const failed = await request();
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /before any write/);
  assert.equal(executionId, undefined);
  const first = request();
  await Promise.race([modelStarted.promise, first.then(() => assert.fail("Chat returned before the model started"))]);
  try {
    assert.equal((await request()).status, 202);
  } finally {
    finishModel.resolve();
  }
  const original = await first;
  assert.equal(original.status, 200);
  assert.equal((await original.json()).reply, "Hi, how can I help?");
  assert.deepEqual(await (await request()).json(), { reply: "Hi, how can I help?" });
  assert.equal(modelCalls, 2);
});

test("keyed and unkeyed adjustment requests are offered the same tools", async () => {
  const request = { id: "f5efb8d0-9f3a-4ae4-bc2e-40fff0d553a1", fingerprint: "a".repeat(64) };
  const offered: string[][] = [];
  const run = (keyed: boolean) => invokeChatGraph({ userMessage: "Set January rent to 12000", history: [] }, {
    userId: keyed ? "keyed-user" : "unkeyed-user",
    now: new Date("2026-12-08T00:00:00Z"),
    budget: new RequestBudget(),
    chatRequest: keyed ? request : undefined,
    supabase: {
      async rpc(name, args) {
        if (name === "get_chat_context") return { data: {} };
        assert.equal(name, "execute_chat_adjustment_request");
        assert.equal(args.p_operation_id, request.id);
        assert.equal(args.p_request_hash, request.fingerprint);
        return { data: args.p_rows };
      },
    },
    genai: {
      models: { generateContent: async () => ({ text: '{"intents":["plan_op"],"confidence":1}' }) },
      chats: {
        create({ config }) {
          offered.push(config.tools.flatMap(({ functionDeclarations }) => functionDeclarations.map(({ name }) => name)));
          return { sendMessage: async () => keyed ? ({
            functionCalls: [{ name: "set_adjustment", args: {
              assumption_key: "rent", mode: "override", value: 12000,
              start_month: "2027-01-01", end_month: "2027-01-01",
            } }],
          }) : ({ text: "Which adjustment?" }) };
        },
      },
    },
  });
  await run(false);
  const saved = await run(true);
  assert.deepEqual(offered[0], offered[1]);
  assert.ok(offered[1].includes("set_budget"));
  assert.match(saved.reply, /12,000/);
  assert.equal(saved.toolOutcomes[0].status, "success");
});
