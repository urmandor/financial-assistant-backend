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