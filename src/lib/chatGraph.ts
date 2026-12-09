import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { computeActualVsBudget, effectiveBudgets } from "./actuals";
import { sortAlerts } from "./alerts";
import { getKnownCategories } from "./categories";
import { loadChatData } from "./chatData";
import { peopleBlockFromRows } from "./chatPeople";
import {
  classifyChatRoute,
  isTrivialGreeting,
  resolveOperationData,
  resolveRequiredData,
  resolveScopeWindow,
} from "./chatPlanner";
import {
  buildAccountsBlock,
  buildCategoriesBlock,
  buildChatSystemInstruction,
  buildUncategorizedBlock,
  summarizeUncategorizedMerchants,
} from "./chatPrompt";
import { adjustmentReceipt } from "./chatAdjustmentRequest";
import type { ChatRequestIdentity } from "./chatRequest";
import { bulkSetAdjustments } from "./chatBulk";
import { invalidateUserCache } from "./userCache";
import { validateChatToolCalls, type ChatToolset } from "./chatToolValidation";
import type {
  BatchApprovalEvaluation,
  ChatFunctionCall,
  ChatToolOutcome,
  DataDomain,
  ResolvedScopeWindow,
  RoutePlan,
} from "./chatTypes";
import { readOnlyFallback } from "./chatFallback";
import { generateChatWithTools, stepChatWithFunctionResults, answerFromToolResults, withTimeout } from "./gemini";
import { incomeCategoryNames } from "./kinds";
import { karachiToday } from "./months";
import { buildProjection } from "./projection";
import { RequestBudget } from "./requestBudget";
import { executeChatToolCalls } from "./toolExecutor";
import { buildToolset, evaluateBatchApproval, isReadOnlyTool } from "./toolRegistry";

export type ChatGraphRuntime = {
  supabase: any;
  genai: any;
  userId?: string;
  now: Date;
  budget: RequestBudget;
  readResults?: Map<string, { output: unknown }>;
  chatRequest?: ChatRequestIdentity;
  beforeWrite?: () => Promise<void>;
};

const ChatGraphState = Annotation.Root({
  userMessage: Annotation<string>(),
  history: Annotation<Array<{ role: string; content: string }>>(),
  isGreeting: Annotation<boolean | undefined>(),
  routePlan: Annotation<RoutePlan | undefined>(),
  requiredDomains: Annotation<DataDomain[] | undefined>(),
  scopeWindow: Annotation<ResolvedScopeWindow | undefined>(),
  chatData: Annotation<any>(),
  systemInstruction: Annotation<string | undefined>(),
  tools: Annotation<ChatToolset | undefined>(),
  offeredTools: Annotation<ChatToolset | undefined>(),
  agentText: Annotation<string | undefined>(),
  agentSteps: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
  functionCalls: Annotation<ChatFunctionCall[] | undefined>(),
  pendingToolResults: Annotation<any[] | undefined>(),
  toolOutcomes: Annotation<ChatToolOutcome[]>({
    reducer: (previous, batch) => previous.concat(batch),
    default: () => [],
  }),
  shouldLoopAgent: Annotation<boolean | undefined>(),
  chatSession: Annotation<any>(),
  approvalEvaluation: Annotation<BatchApprovalEvaluation | undefined>(),
  timings: Annotation<Record<string, number>>({
    reducer: (prev, next) => ({ ...(prev ?? {}), ...(next ?? {}) }),
    default: () => ({}),
  }),
  reply: Annotation<string | undefined>(),
  errorStatus: Annotation<number | undefined>(),
  errorMessage: Annotation<string | undefined>(),
});

type GraphState = typeof ChatGraphState.State;

async function buildPromptAsync(
  chatData: any,
  domains: Set<DataDomain>,
  scopeWindow: ResolvedScopeWindow,
  hasTools: boolean,
  intents: string[],
  now: Date,
  supabase?: any
): Promise<string> {
  const {
    transactions: transactions2,
    budgets: budgets2,
    assumptions: assumptions2,
    escalationRules,
    adjustments,
    buckets: buckets2,
  } = chatData;

  const bucketBalances = new Map((buckets2 ?? []).map((b: any) => [b.name, Number(b.current_balance ?? 0)]));
  const bucketContributions = new Map(
    (buckets2 ?? []).map((b: any) => [b.name, Number(b.monthly_contribution ?? 0)])
  );
  const goals2 = (chatData.goalRows ?? []).map((g: any) => {
    const target = Number(g.target_amount ?? 0);
    const progressAmount =
      g.bucket_name && bucketBalances.has(g.bucket_name)
        ? bucketBalances.get(g.bucket_name)
        : Number(g.current_amount ?? 0);
    const progressPct = target > 0 ? Math.max(0, Math.round((Number(progressAmount) / target) * 1000) / 10) : 0;
    const monthlyContribution = Number(g.monthly_contribution ?? 0);
    const bucketContribution = g.bucket_name ? Number(bucketContributions.get(g.bucket_name) ?? 0) : 0;
    const plannedMonthly =
      monthlyContribution > 0 ? monthlyContribution : bucketContribution > 0 ? bucketContribution : 0;
    return {
      ...g,
      progress_amount: progressAmount,
      target_amount: target,
      progress_pct: progressPct,
      monthly_contribution: monthlyContribution,
      planned_monthly: plannedMonthly,
      required_monthly: 0,
      shortfall: Math.max(0, target - Number(progressAmount)),
      status: Number(progressAmount) >= target && target > 0 ? "funded" : g.target_date ? "on_track" : "no_deadline",
    };
  });

  let effBudgets = budgets2;
  if ((domains.has("budgets") || domains.has("plan")) && assumptions2 && assumptions2.length > 0 && supabase) {
    try {
      const { projections: monthProj } = buildProjection(
        { assumptions: assumptions2, escalationRules, adjustments, buckets: buckets2, goals: [] },
        { months: 1, startMonth: scopeWindow.month },
        now
      );
      effBudgets = await effectiveBudgets(supabase, scopeWindow.month, now, {
        legacy: budgets2,
        projections: monthProj,
      });
    } catch (effErr) {
      console.error("Chat effective budgets error:");
    }
  }

  const allRules = (chatData.rules ?? []).map((r: any) => ({
    merchant_pattern: String(r.merchant_pattern),
    category: String(r.category),
  }));
  const rulesBlock =
    allRules.length > 0 ? allRules.slice(0, 60).map((r: any) => `${r.merchant_pattern} -> ${r.category}`).join("\n") : "No rules set";

  let categoriesBlock = "Categories unavailable";
  if (domains.has("categories") && supabase) {
    try {
      const known = await getKnownCategories(supabase, {
        budgets: budgets2,
        rules: allRules,
        tableRows: chatData.categoryRows,
        transactions: transactions2,
      });
      categoriesBlock = buildCategoriesBlock(known, effBudgets, allRules);
    } catch (categoriesErr) {
      console.error("Chat categories context error:");
    }
  }

  const accountsBlock = buildAccountsBlock(
    (chatData.accounts ?? []).map((a: any) => ({
      name: String(a.name),
      type: String(a.type),
      identifiers: Array.isArray(a.identifiers) ? a.identifiers : [],
    }))
  );

  const incomeCategories = incomeCategoryNames({
    income: (chatData.categoryRows ?? []).filter((r: any) => r.kind === "income").map((r: any) => String(r.name)),
    expense: (chatData.categoryRows ?? []).filter((r: any) => r.kind !== "income").map((r: any) => String(r.name)),
  });

  const uncategorizedBlock = buildUncategorizedBlock(
    summarizeUncategorizedMerchants((chatData.uncategorized ?? []).filter((r: any) => !r.person))
  );
  const peopleBlock = peopleBlockFromRows(chatData.people ?? [], chatData.taggedRows ?? []);
  const top = sortAlerts(chatData.alerts ?? []).slice(0, 10);
  const alertsBlock =
    top.length > 0 ? top.map((a: any) => `- [${a.severity}] ${a.title}: ${a.detail}`).join("\n") : "No active alerts";

  let actualsBlock = "Actual vs budget unavailable";
  if (domains.has("budgets")) {
    try {
      const avb = computeActualVsBudget({
        budgets: effBudgets,
        transactions: chatData.monthTransactions ?? [],
        month: scopeWindow.month,
        today: karachiToday(now),
      });
      const tracked = avb.budgets.filter((b: any) => b.tracked);
      const lines = tracked.map((b: any) => {
        const pace =
          b.pace?.projected_month_end != null
            ? `, pace ${b.pace.pace_status === "projected_over" ? "projected over" : "on pace"} (projected PKR ${b.pace.projected_month_end} by month end)`
            : "";
        const covers = b.categories && b.categories.length > 0 ? ` [covers ${b.categories.join(", ")}]` : "";
        return `- ${b.category}${covers}: PKR ${b.spent} of PKR ${b.limit} (${b.pct}%), ${b.status}${pace}`;
      });
      const untracked = avb.budgets.filter((b: any) => !b.tracked).map((b: any) => b.category);
      const unbudgeted = avb.unbudgeted.map((u: any) => `${u.category} PKR ${u.amount} (${u.count})`).join(", ");
      actualsBlock = [
        lines.length > 0 ? lines.join("\n") : "No logged transactions match a budget category yet",
        untracked.length > 0
          ? `No transactions tracked for: ${untracked.join(", ")} (not a problem; fixed items like rent are never logged)`
          : "",
        unbudgeted ? `Unbudgeted spend: ${unbudgeted}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    } catch (actualsErr) {
      console.error("Chat actuals context error:");
    }
  }

  return buildChatSystemInstruction(
    {
      ...chatData,
      transactions: transactions2,
      monthTransactions: chatData.monthTransactions,
      budgets: effBudgets,
      assumptions: assumptions2,
      escalationRules,
      adjustments,
      buckets: buckets2,
      goals: goals2,
      rulesBlock,
      alertsBlock,
      actualsBlock,
      categoriesBlock,
      uncategorizedBlock,
      accountsBlock,
      peopleBlock,
      incomeCategories,
    },
    {
      domains,
      hasTools,
      intents,
      scopeLabel: scopeWindow.label,
    }
  );
}

function getRuntime(config?: LangGraphRunnableConfig): ChatGraphRuntime {
  const runtime = config?.configurable?.runtime as ChatGraphRuntime | undefined;
  if (!runtime) {
    throw new Error("ChatGraphRuntime missing from config.configurable.runtime");
  }
  return runtime;
}

const MAX_AGENT_STEPS = 5;
const MAX_TOOL_CALLS = 25;

function byCallPosition(a: ChatToolOutcome, b: ChatToolOutcome): number {
  return Number(a.callId.split(":")[1]) - Number(b.callId.split(":")[1]);
}

const GREETING_SYSTEM_INSTRUCTION =
  "You are a friendly personal finance assistant for a user in Pakistan (PKR). Reply warmly and concisely to the user's greeting or acknowledgement, and offer help with their spending, budgets, goals, or cash-flow projections.";

function buildCompiledChatGraph() {
  const classifyIntentNode = async (state: GraphState, config?: LangGraphRunnableConfig) => {
    const t0 = Date.now();
    const runtime = getRuntime(config);

    if (isTrivialGreeting(state.userMessage)) {
      const routePlan = {
        intents: ["chat" as const],
        requiredData: [],
        scope: { kind: "current_month" as const },
        requiresClarification: false,
        confidence: 1,
      };
      const ms = Date.now() - t0;
      console.log(JSON.stringify({ stage: "classify_intent", isGreeting: true, routePlan, ms }));
      return {
        isGreeting: true,
        routePlan,
        requiredDomains: [],
        systemInstruction: GREETING_SYSTEM_INSTRUCTION,
        tools: [],
        timings: { classify_intent_ms: ms },
      };
    }

    const routePlan = await classifyChatRoute(
      runtime.genai,
      state.userMessage,
      state.history,
      runtime.budget,
      runtime.now
    );
    const ms = Date.now() - t0;
    console.log(JSON.stringify({ stage: "classify_intent", isGreeting: false, intents: routePlan.intents, ms }));
    return {
      isGreeting: false,
      routePlan,
      timings: { classify_intent_ms: ms },
    };
  };

  const clarifyNode = async (state: GraphState) => {
    const t0 = Date.now();
    const question =
      state.routePlan?.clarificationQuestion ??
      "Could you share a bit more detail about what you'd like me to look up or update?";
    return {
      reply: question,
      timings: { clarify_ms: Date.now() - t0 },
    };
  };

  const resolveDataAndToolsNode = async (state: GraphState, config?: LangGraphRunnableConfig) => {
    const t0 = Date.now();
    const runtime = getRuntime(config);
    const plan = state.routePlan!;
    const domainSet = resolveRequiredData(plan);
    const scopeWindow = resolveScopeWindow(plan.scope, runtime.now);
    const tools = buildToolset(plan.intents, "read_write");

    const tDb = Date.now();
    const { data: chatData, transactionsError } = await loadChatData(
      runtime.supabase,
      { from: scopeWindow.from, toExclusive: scopeWindow.toExclusive },
      runtime.userId,
      domainSet
    );
    const resolve_load_db_ms = Date.now() - tDb;

    if (transactionsError) {
      console.error("Supabase error:");
      return {
        errorStatus: 500,
        errorMessage: "Failed to fetch transaction data",
        timings: {
          resolve_load_db_ms,
          resolve_data_ms: Date.now() - t0,
        },
      };
    }

    const tPrompt = Date.now();
    const systemInstruction = await buildPromptAsync(
      chatData,
      domainSet,
      scopeWindow,
      tools.length > 0,
      plan.intents,
      runtime.now,
      runtime.supabase
    );
    const resolve_build_prompt_ms = Date.now() - tPrompt;
    const providedTools = tools.flatMap((t: any) => (t.functionDeclarations ?? []).map((d: any) => d.name));

    console.log(
      JSON.stringify({
        stage: "resolve_data",
        resolvedDomains: [...domainSet],
        scopeWindow,
        providedToolCount: providedTools.length,
        providedTools,
        promptChars: systemInstruction.length,
        dbMs: resolve_load_db_ms,
        promptMs: resolve_build_prompt_ms,
      })
    );

    return {
      requiredDomains: [...domainSet],
      scopeWindow,
      chatData,
      tools,
      systemInstruction,
      timings: {
        resolve_load_db_ms,
        resolve_build_prompt_ms,
        resolve_data_ms: Date.now() - t0,
      },
    };
  };

  const runAgentNode = async (state: GraphState, config?: LangGraphRunnableConfig) => {
    if (state.errorStatus) return {};
    const t0 = Date.now();
    const runtime = getRuntime(config);
    const nextStep = (state.agentSteps ?? 0) + 1;

    if (state.pendingToolResults && state.chatSession) {
      const canContinueTools = nextStep < MAX_AGENT_STEPS && runtime.budget.remaining >= 6;
      const offeredTools = canContinueTools ? (state.tools ?? []) : [];
      const stepResult = await withTimeout(
        stepChatWithFunctionResults(
          state.chatSession,
          state.functionCalls ?? [],
          state.pendingToolResults,
          offeredTools,
          state.systemInstruction,
          runtime.budget
        ),
        6e4
      ).catch(() => null);
      if (stepResult === null) {
        const reply = readOnlyFallback(state.functionCalls ?? [], state.pendingToolResults) ??
          "I completed a lookup, but couldn't generate a summary.";
        return { reply, functionCalls: [], shouldLoopAgent: false };
      }
      const step_ms = Date.now() - t0;
      const nextCalls = (stepResult.functionCalls ?? []) as ChatFunctionCall[];
      console.log(
        JSON.stringify({
          stage: "run_agent",
          step: nextStep,
          directReply: nextCalls.length === 0,
          functionCalls: nextCalls.length,
          ms: step_ms,
        })
      );

      if (nextCalls.length === 0) {
        let finalReply = stepResult.text;
        if (!finalReply.trim() && runtime.budget.remaining >= 1) {
          try {
            finalReply = await withTimeout(
              answerFromToolResults(runtime.genai, {
                question: state.userMessage,
                calls: state.functionCalls ?? [],
                results: state.pendingToolResults,
                budget: runtime.budget,
              }),
              6e4
            );
          } catch (err) {
            console.warn("Multi-step stateless fallback failed:");
          }
        }
        if (!finalReply.trim()) {
          finalReply =
            readOnlyFallback(state.functionCalls ?? [], state.pendingToolResults) ??
            "I checked the data, but could not generate a summary.";
        }
        return {
          agentSteps: nextStep,
          agentText: finalReply,
          functionCalls: [],
          pendingToolResults: undefined,
          shouldLoopAgent: false,
          reply: finalReply,
          timings: { [`run_agent_step${nextStep}_ms`]: step_ms },
        };
      }

      return {
        agentSteps: nextStep,
        agentText: stepResult.text,
        functionCalls: nextCalls,
        offeredTools,
        reply: offeredTools.length === 0
          ? readOnlyFallback(state.functionCalls ?? [], state.pendingToolResults) ?? undefined
          : undefined,
        pendingToolResults: undefined,
        shouldLoopAgent: false,
        timings: { [`run_agent_step${nextStep}_ms`]: step_ms },
      };
    }

    const result = await withTimeout(
      generateChatWithTools(runtime.genai, state.userMessage, {
        systemInstruction: state.systemInstruction,
        history: state.history,
        budget: runtime.budget,
        tools: state.tools ?? [],
      }),
      6e4
    );
    const run_agent_ms = Date.now() - t0;

    const calls = (result.functionCalls ?? []) as ChatFunctionCall[];
    console.log(
      JSON.stringify({
        stage: "run_agent",
        step: nextStep,
        directReply: calls.length === 0,
        functionCalls: calls.length,
        ms: run_agent_ms,
      })
    );

    if (calls.length === 0) {
      return {
        agentSteps: nextStep,
        agentText: result.text,
        functionCalls: [],
        pendingToolResults: undefined,
        shouldLoopAgent: false,
        reply: result.text,
        timings: { run_agent_ms },
      };
    }

    return {
      agentSteps: nextStep,
      agentText: result.text,
      functionCalls: calls,
      offeredTools: state.tools ?? [],
      pendingToolResults: undefined,
      shouldLoopAgent: false,
      chatSession: result.chat,
      timings: { run_agent_ms },
    };
  };

  const executeToolsNode = async (state: GraphState, config?: LangGraphRunnableConfig) => {
    const { valid, rejected } = validateChatToolCalls(
      state.functionCalls ?? [],
      state.offeredTools ?? [],
      state.agentSteps
    );
    const runtime = getRuntime(config);
    const remainingCalls = Math.max(0, MAX_TOOL_CALLS - state.toolOutcomes.length);
    const calls = valid.slice(0, remainingCalls);
    const capped: ChatToolOutcome[] = valid.slice(remainingCalls).map(({ callId, name }) => ({
      callId, name, status: "skipped", reason: "request_tool_limit",
    }));
    const cappedNote = capped.length
      ? "I reached the tool-call limit before running: " + [...new Set(capped.map((call) => call.name.replace(/_/g, " ")))].join(", ") + "."
      : "";
    const rejectedNote = rejected.length
      ? "I couldn't run " + rejected.length + " proposed tool call(s) because they were unavailable or had invalid arguments."
      : "";
    if (rejected.length) console.log(JSON.stringify({ stage: "validate_tools", rejected }));
    const excluded = [...rejected, ...capped].sort(byCallPosition);
    if (calls.length === 0) {
      return {
        reply: [state.reply, rejectedNote, cappedNote].filter(Boolean).join("\n\n"),
        shouldLoopAgent: false,
        toolOutcomes: excluded,
      };
    }

    const t0 = Date.now();
    // Evaluate risk assessment (Phase 3 will pause with interrupt() when requiresBatchApproval)
    const approvalEvaluation = evaluateBatchApproval(calls);

    // Ensure mandatory operation-level domains are loaded if not already fetched
    const alreadyLoaded = new Set<DataDomain>(state.requiredDomains ?? []);
    const opNeeded = resolveOperationData(calls.map((c) => c.name));
    const missing = new Set<DataDomain>([...opNeeded].filter((d) => !alreadyLoaded.has(d)));

    let chatData = state.chatData;
    const loadedDomains = new Set(alreadyLoaded);
    let execute_lazy_load_ms = 0;
    if (missing.size > 0 && state.scopeWindow) {
      const tLazy = Date.now();
      const { data: extraData, transactionsError } = await loadChatData(
        runtime.supabase,
        { from: state.scopeWindow.from, toExclusive: state.scopeWindow.toExclusive },
        runtime.userId,
        missing
      );
      execute_lazy_load_ms = Date.now() - tLazy;
      if (extraData && !transactionsError) {
        for (const domain of missing) loadedDomains.add(domain);
        chatData = {
          ...chatData,
          ...(missing.has("transactions")
            ? { transactions: extraData.transactions }
            : {}),
          ...(missing.has("transactions") || missing.has("budgets")
            ? { monthTransactions: extraData.monthTransactions } : {}),
          ...(missing.has("alerts") ? { alerts: extraData.alerts } : {}),
          ...(missing.has("categories") || missing.has("transactions") ? { uncategorized: extraData.uncategorized } : {}),
          ...(missing.has("people") || missing.has("transactions") ? { taggedRows: extraData.taggedRows } : {}),
        };
      }
    }

    if (runtime.chatRequest && excluded.length === 0 && state.toolOutcomes.length === 0 &&
      calls.every((call) => call.name === "set_adjustment")) {
      runtime.readResults?.clear();
      const enoughBudget = runtime.budget.remaining >= (runtime.beforeWrite ? 5 : 4);
      if (enoughBudget) await runtime.beforeWrite?.();
      const attempt = enoughBudget
        ? await bulkSetAdjustments(runtime.supabase, calls, chatData.assumptions ?? [], runtime.chatRequest)
        : null;
      if (attempt?.error === "adjustment_request_conflict") {
        const toolOutcomes: ChatToolOutcome[] = calls.map(({ callId, name }) => ({
          callId, name, status: "rejected", reason: "adjustment_request_conflict",
        }));
        return { toolOutcomes, errorStatus: 409, errorMessage: "This idempotency key belongs to a different request." };
      }
      if (runtime.userId && (attempt?.receipt || attempt?.error === "unconfirmed_adjustment_write")) {
        invalidateUserCache(runtime.userId);
      }
      const toolOutcomes: ChatToolOutcome[] = calls.map((call) => {
        const { callId, name } = call;
        const saved = attempt?.outputs.get(call);
        if (saved) return { callId, name, status: "success", result: saved.output };
        if (!attempt || attempt.receipt) {
          return { callId, name, status: "skipped", reason: attempt ? "previous_receipt_recovered" : "request_lookup_limit" };
        }
        return { callId, name, status: "failed", reason: attempt.error ?? "invalid_adjustment" };
      });
      console.log(JSON.stringify({ stage: "execute_tools", outcomes: toolOutcomes.map(({ callId, name, status }) => ({ callId, name, status })) }));
      if (attempt?.error === "unconfirmed_adjustment_write") {
        return { toolOutcomes, errorStatus: 503, errorMessage: "The adjustment outcome is unconfirmed. Retry with the same idempotency key." };
      }
      return {
        toolOutcomes,
        reply: attempt?.receipt ? adjustmentReceipt(attempt.receipt)
          : attempt ? "No adjustments were saved. Check the plan item, values, and date ranges."
            : "No adjustments were started before the lookup limit. Retry with the same idempotency key.",
      };
    }

    const allReadOnly = calls.every((c) => isReadOnlyTool(c.name));
    const canLoopReadOnly =
      excluded.length === 0 && state.toolOutcomes.length + calls.length < MAX_TOOL_CALLS && allReadOnly &&
      (state.agentSteps ?? 1) < MAX_AGENT_STEPS &&
      runtime.budget.remaining >= 6 &&
      Boolean(state.chatSession);

    if (!allReadOnly) {
      await runtime.beforeWrite?.();
      runtime.readResults?.clear();
    }
    const tExec = Date.now();
    const outcome = await executeChatToolCalls({
      supabase: runtime.supabase,
      genai: runtime.genai,
      userId: runtime.userId,
      now: runtime.now,
      budget: runtime.budget,
      chatData,
      userMessage: state.userMessage,
      functionCalls: calls,
      chatSession: excluded.length ? undefined : state.chatSession,
      systemInstruction: state.systemInstruction,
      skipFinalAnswer: canLoopReadOnly,
      hasExcludedCalls: excluded.length > 0,
      readResults: allReadOnly ? runtime.readResults : undefined,
      readScope: JSON.stringify([runtime.userId, state.scopeWindow?.from, state.scopeWindow?.toExclusive]),
    });
    const toolOutcomes = [...outcome.outcomes, ...excluded].sort(byCallPosition);
    const execute_call_ms = Date.now() - tExec;
    const totalMs = Date.now() - t0;
    const willLoop =
      canLoopReadOnly && outcome.executedCalls.length > 0 && outcome.skippedCalls.length === 0;

    console.log(
      JSON.stringify({
        stage: "execute_tools",
        step: state.agentSteps ?? 1,
        opDomains: [...opNeeded],
        lazyLoaded: [...missing],
        approval: {
          requiresBatchApproval: approvalEvaluation.requiresBatchApproval,
          perCall: approvalEvaluation.perCall.map((p) => ({
            tool: p.call.name,
            requiresApproval: p.assessment.requiresApproval,
            reasons: p.assessment.reasons,
          })),
        },
        outcomes: toolOutcomes.map(({ callId, name, status }) => ({ callId, name, status })),
        willLoop,
        lazyMs: execute_lazy_load_ms,
        execMs: execute_call_ms,
        ms: totalMs,
      })
    );

    const stepNum = state.agentSteps ?? 1;
    const timingSuffix = stepNum === 1 ? "" : `_step${stepNum}`;

    if (willLoop) {
      return {
        approvalEvaluation,
        toolOutcomes,
        chatData,
        requiredDomains: [...loadedDomains],
        pendingToolResults: outcome.allCallResults,
        shouldLoopAgent: true,
        timings: {
          [`execute_lazy_load${timingSuffix}_ms`]: execute_lazy_load_ms,
          [`execute_call${timingSuffix}_ms`]: execute_call_ms,
          [`execute_tools${timingSuffix}_ms`]: totalMs,
        },
      };
    }

    return {
      approvalEvaluation,
      toolOutcomes,
      pendingToolResults: undefined,
      shouldLoopAgent: false,
      reply: [
        outcome.reply || "I couldn't finish the requested lookups.",
        rejectedNote,
        cappedNote,
      ].filter(Boolean).join("\n\n"),
      timings: {
        [`execute_lazy_load${timingSuffix}_ms`]: execute_lazy_load_ms,
        [`execute_call${timingSuffix}_ms`]: execute_call_ms,
        [`execute_tools${timingSuffix}_ms`]: totalMs,
      },
    };
  };

  const graph = new StateGraph(ChatGraphState)
    .addNode("classify_intent", classifyIntentNode)
    .addNode("clarify", clarifyNode)
    .addNode("resolve_data", resolveDataAndToolsNode)
    .addNode("run_agent", runAgentNode)
    .addNode("execute_tools", executeToolsNode)
    .addEdge(START, "classify_intent")
    .addConditionalEdges("classify_intent", (state) => {
      if (state.isGreeting) return "run_agent";
      if (state.routePlan?.requiresClarification && (state.routePlan.confidence ?? 1) < 0.6) {
        return "clarify";
      }
      return "resolve_data";
    })
    .addEdge("clarify", END)
    .addConditionalEdges("resolve_data", (state) => (state.errorStatus ? END : "run_agent"))
    .addConditionalEdges("run_agent", (state) =>
      state.functionCalls && state.functionCalls.length > 0 ? "execute_tools" : END
    )
    .addConditionalEdges("execute_tools", (state) =>
      state.shouldLoopAgent ? "run_agent" : END
    );

  return graph.compile();
}

export const compiledChatGraph = buildCompiledChatGraph();

export async function invokeChatGraph(
  input: { userMessage: string; history: Array<{ role: string; content: string }> },
  runtime: ChatGraphRuntime
) {
  return compiledChatGraph.invoke(input, {
    recursionLimit: 2 * MAX_AGENT_STEPS + 4,
    configurable: { runtime: { ...runtime, readResults: new Map() } },
  });
}
