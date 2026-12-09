import { removeAdjustment } from "./adjustments";
import { removeAssumption, upsertAssumption } from "./assumptions";
import { deleteBucketByName } from "./bucketDelete";
import { contributeToBucket, createBucket, drawFromBucket, setBucketBalance } from "./buckets";
import { upsertBudget } from "./budgets";
import { createCategoryWithRules } from "./categories";
import { analyzeFinancesFromChat, getSpendingBreakdownFromChat } from "./chatAnalysis";
import { finalAnswer } from "./chatAnswer";
import { setCategoryBudgetFromChat } from "./chatBudgets";
import { bulkSetAdjustments, bulkSetEscalationRules } from "./chatBulk";
import { deleteBudgetFromChat, deleteCategoryFromChat, renameCategoryFromChat } from "./chatCategories";
import { planRowsOf, reloadInputs, tablesTouchedBy } from "./chatData";
import { actionReceipt, readOnlyFallback } from "./chatFallback";
import { canStartCall, partialReport, toolLimit } from "./chatPartial";
import {
  addPersonFromChat,
  getPersonSummaryFromChat,
  recordPersonTransferFromChat,
  recordRepaymentFromChat,
  tagTransactionsFromChat,
} from "./chatPeople";
import { deleteCategoryRule, setCategoryRule } from "./chatRules";
import { logTransactionFromChat, removeAccountFromChat, setAccountFromChat } from "./chatTransactions";
import type { ChatFunctionCall, ChatToolOutcome } from "./chatTypes";
import { removeEscalationRule, upsertEscalationRule } from "./escalationRules";
import { resolveFundName } from "./funds";
import { answerFromToolResults, continueChatAfterFunctionCall, withTimeout } from "./gemini";
import { removeGoal, upsertGoal } from "./goals";
import { TX_KINDS, budgetCategoryError, isTxKind } from "./kinds";
import { resolvePersonName } from "./people";
import { beginPlanImpact, finishPlanImpact } from "./planImpact";
import { buildProjection, loadProjectionInputs } from "./projection";
import { MAX_REPEAT_EVERY, effectiveRepeat, repeatWrite } from "./repeat";
import { isSubrequestError, RequestBudget } from "./requestBudget";
import { simulate } from "./simulate";
import { sumPlan } from "./sumPlan";
import { getCacheInvalidationTools, isReadOnlyTool } from "./toolRegistry";
import { deleteTransactions, findTransactions, planDelete, undoLastDelete, updateTransaction } from "./transactionAdmin";
import { resolveUpdateChanges } from "./transactionKinds";
import { invalidateUserCache } from "./userCache";

export const FALLBACK_TOOL_ERROR_REPLY = "Sorry, something went wrong handling that request. Please try again.";
const ISO_DATE_RE5 = /^\d{4}-\d{2}-\d{2}$/;

function describeTransaction(t: any) {
  const kind = isTxKind(t.kind) && t.kind !== "expense" ? `, ${t.kind}` : "";
  return `${t.date}, ${t.merchant}, PKR ${t.amount}, ${t.category}${kind}`;
}

function finderFromArgs(args: Record<string, any>) {
  return {
    id: args.id ? String(args.id).trim() : null,
    merchant: args.merchant ? String(args.merchant).trim() : null,
    amount: args.amount !== void 0 && args.amount !== null ? Number(args.amount) : null,
    date: args.date ? String(args.date).trim() : null,
  };
}

function clarifyReply(rows2: any[], verb: string) {
  const shown = rows2.slice(0, 10).map((t) => `- ${describeTransaction(t)}`).join("\n");
  const more = rows2.length > 10 ? `\n...and ${rows2.length - 10} more.` : "";
  return `I found ${rows2.length} matching transactions, so I haven't ${verb} anything:\n${shown}${more}\nWhich one do you mean? Give me the date or amount.`;
}

function canonicalArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalArgs);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonicalArgs(item)]));
  }
  return value;
}

export async function executeChatToolCalls(params: {
  supabase: any;
  genai: any;
  userId?: string;
  now: Date;
  budget: RequestBudget;
  chatData: any;
  userMessage: string;
  functionCalls: Array<ChatFunctionCall & { callId: string }>;
  chatSession?: any;
  systemInstruction?: string;
  skipFinalAnswer?: boolean;
  readResults?: Map<string, { output: unknown }>;
  readScope?: string;
  hasExcludedCalls?: boolean;
}): Promise<{
  executedCalls: ChatFunctionCall[];
  functionResults: any[];
  allCallResults: any[];
  outcomes: ChatToolOutcome[];
  skippedCalls: ChatFunctionCall[];
  fallbackReply: string | null;
  reply: string;
}> {
  const {
    supabase,
    genai,
    userId,
    now,
    budget,
    chatData,
    userMessage,
    functionCalls,
    chatSession,
    systemInstruction,
    skipFinalAnswer,
    readResults,
    readScope,
    hasExcludedCalls,
  } = params;

  const { assumptions: assumptions2 } = chatData;
  const planRows = planRowsOf(chatData);
  let _baseInputs: any = null;
  const getBaseInputs = async () => {
    if (!_baseInputs) {
      _baseInputs = await loadProjectionInputs(supabase, now, planRows);
    }
    return _baseInputs;
  };

  const executedCalls: ChatFunctionCall[] = [];
  const functionResults: any[] = [];
  let fallbackReply: string | null = null;

  const impactCtx = budget.remaining >= 12 ? await beginPlanImpact(functionCalls, getBaseInputs, now) : null;
  const escCalls = functionCalls.filter((fc) => fc.name === "set_escalation_rule");
  const adjCalls = functionCalls.filter((fc) => fc.name === "set_adjustment");
  const bulkEsc = escCalls.length >= 2 && budget.remaining > 2
    ? await bulkSetEscalationRules(supabase, escCalls, userId).catch(() => ({ outputs: new Map(), error: "unconfirmed_bulk_write" }))
    : { outputs: new Map(), error: void 0 };
  const bulkAdj = adjCalls.length >= 1 && budget.remaining > 3
    ? await bulkSetAdjustments(supabase, adjCalls, assumptions2 ?? []).catch(() => ({ outputs: new Map(), error: "unconfirmed_bulk_write" }))
    : { outputs: new Map(), error: void 0 };

  const assumptionKeys = new Set((assumptions2 ?? []).map((a: any) => String(a.key)));
  const limit = toolLimit(budget, !!impactCtx);
  const skippedCalls: ChatFunctionCall[] = [];
  const failures = new Map<ChatFunctionCall, string>();
  let uncertainWrite = Boolean(bulkEsc.error || bulkAdj.error);
  let outOfBudget = false;

  for (const functionCall of functionCalls) {
    const readKey = readResults && isReadOnlyTool(functionCall.name)
      ? JSON.stringify([readScope, functionCall.name, canonicalArgs(functionCall.args ?? {})])
      : undefined;
    const cached = readKey === undefined ? undefined : readResults?.get(readKey);
    if (cached) {
      executedCalls.push(functionCall);
      functionResults.push(cached);
      continue;
    }
    const handledInBulk = bulkEsc.outputs.has(functionCall) || bulkAdj.outputs.has(functionCall) ||
      (functionCall.name === "set_escalation_rule" && Boolean(bulkEsc.error)) ||
      (functionCall.name === "set_adjustment" && Boolean(bulkAdj.error));
    if (!handledInBulk && !canStartCall(budget, limit, outOfBudget)) {
      outOfBudget = true;
      skippedCalls.push(functionCall);
      continue;
    }
    fallbackReply = null;
    try {
      const args = functionCall.args ?? {};
      switch (functionCall.name) {
        case "set_budget": {
          const category = String(args.category ?? "").trim();
          const monthlyLimit = Number(args.monthly_limit);
          if (!category || Number.isNaN(monthlyLimit)) {
            fallbackReply = "I couldn't understand the budget details \u2014 please specify a category and a PKR amount.";
            break;
          }
          const budgetKindError = budgetCategoryError(category);
          if (budgetKindError) {
            fallbackReply = `I couldn't set that budget: ${budgetKindError}.`;
            break;
          }
          const { error: upsertError } = await upsertBudget(supabase, category, monthlyLimit, userId);
          if (upsertError) {
            console.error("Budget upsert error:");
            fallbackReply = `Sorry, I couldn't save that budget. ${upsertError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, category, monthly_limit: monthlyLimit } });
          break;
        }
        case "log_transaction": {
          const outcome = await logTransactionFromChat(supabase, args, now, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "set_account": {
          const outcome = await setAccountFromChat(supabase, args, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "remove_account": {
          const outcome = await removeAccountFromChat(supabase, args, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "set_assumption": {
          const key = String(args.key ?? "").trim();
          const label2 = args.label ? String(args.label).trim() : void 0;
          const value = args.value === void 0 || args.value === null ? void 0 : Number(args.value);
          const category = args.category ? String(args.category).trim() : void 0;
          const typeArg = args.assumption_type ? String(args.assumption_type).trim() : void 0;
          const isRecurring = typeof args.is_recurring === "boolean" ? args.is_recurring : void 0;
          let requestedRepeat: number | undefined;
          if (args.repeat_every_months !== void 0 && args.repeat_every_months !== null) {
            requestedRepeat = Math.round(Number(args.repeat_every_months));
          } else if (args.recurrence === "monthly" || args.recurrence === "yearly") {
            requestedRepeat = args.recurrence === "yearly" ? 12 : 1;
          }
          const startMonth = args.start_month === void 0 ? void 0 : args.start_month ? String(args.start_month) : null;
          const endMonth = args.end_month === void 0 ? void 0 : args.end_month ? String(args.end_month) : null;
          const spendCategories = args.spend_categories === void 0
            ? void 0
            : Array.isArray(args.spend_categories)
              ? args.spend_categories.map((c2: any) => String(c2 ?? "").trim()).filter(Boolean)
              : [];
          let intoBucket: string | null | undefined;
          if (args.into_bucket !== void 0) {
            const raw2 = args.into_bucket ? String(args.into_bucket).trim() : "";
            if (!raw2) intoBucket = null;
            else {
              const fund = await resolveFundName(supabase, raw2);
              if (!fund.ok) {
                fallbackReply = `I couldn't save that into a fund: ${fund.error}.`;
                break;
              }
              intoBucket = fund.value;
            }
          }
          let paidFromBucket: string | null | undefined;
          if (args.paid_from_bucket !== void 0) {
            const raw2 = args.paid_from_bucket ? String(args.paid_from_bucket).trim() : "";
            if (!raw2) paidFromBucket = null;
            else {
              const fund = await resolveFundName(supabase, raw2);
              if (!fund.ok) {
                fallbackReply = `I couldn't pay that from a fund: ${fund.error}.`;
                break;
              }
              paidFromBucket = fund.value;
            }
          }
          if (intoBucket && paidFromBucket) {
            fallbackReply = "An item is either an expense paid from a fund or a saving into one, not both. Which is it?";
            break;
          }
          if (intoBucket && paidFromBucket === void 0) paidFromBucket = null;
          if (paidFromBucket && intoBucket === void 0) {
            const { data: cur, error: curError } = await supabase.from("assumptions").select("into_bucket").eq("key", key).maybeSingle();
            if (!curError && cur?.into_bucket) intoBucket = null;
          }
          if (!key || (value !== void 0 && Number.isNaN(value))) {
            fallbackReply = "I couldn't understand that assumption \u2014 please specify its name and, if it has one, an amount.";
            break;
          }
          if (typeArg !== void 0 && typeArg !== "income" && typeArg !== "cost" && typeArg !== "reference") {
            fallbackReply = "An assumption's type has to be income, cost, or reference.";
            break;
          }
          let repeatCols: Record<string, any> = {};
          if (requestedRepeat !== void 0) {
            if (!Number.isInteger(requestedRepeat) || requestedRepeat < 1 || requestedRepeat > MAX_REPEAT_EVERY) {
              fallbackReply = `How often it repeats has to be a whole number of months from 1 to ${MAX_REPEAT_EVERY}.`;
              break;
            }
            const existingRow = (assumptions2 ?? []).find((a: any) => a.key === key);
            const startFor = startMonth !== void 0 ? startMonth : existingRow?.start_month ?? null;
            const recurringFor = isRecurring !== void 0 ? isRecurring : existingRow?.is_recurring !== false;
            if (requestedRepeat > 1 && !recurringFor) {
              fallbackReply = "A one-off cannot repeat. Make it recurring, or keep it a one-off.";
              break;
            }
            if (requestedRepeat > 1 && !startFor) {
              fallbackReply = `An item that repeats every ${requestedRepeat} months needs a first month (start_month). Which month is the first one?`;
              break;
            }
            repeatCols = repeatWrite(requestedRepeat, existingRow);
          }
          const { data: saved, error: assumptionError } = await upsertAssumption(
            supabase,
            {
              key,
              label: label2,
              value,
              category,
              assumption_type: typeArg,
              is_recurring: isRecurring,
              start_month: startMonth,
              end_month: endMonth,
              spend_categories: spendCategories,
              paid_from_bucket: paidFromBucket,
              into_bucket: intoBucket,
              ...(userId ? { user_id: userId } : {}),
              ...repeatCols,
            },
            assumptionKeys.has(key)
          );
          if (!assumptionError) assumptionKeys.add(key);
          if (assumptionError) {
            console.error("Assumption upsert error:");
            fallbackReply = `Sorry, I couldn't save that assumption. ${assumptionError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: {
              success: true,
              key: saved?.key ?? key,
              label: saved?.label,
              value: saved?.value,
              assumption_type: saved?.assumption_type,
              is_recurring: saved?.is_recurring,
              start_month: saved?.start_month,
              end_month: saved?.end_month,
              paid_from_bucket: saved?.paid_from_bucket ?? null,
              into_bucket: saved?.into_bucket ?? null,
              recurrence: saved?.recurrence ?? "monthly",
              repeat_every_months: effectiveRepeat(saved),
              spend_categories: saved?.spend_categories,
            },
          });
          break;
        }
        case "remove_assumption": {
          const key = String(args.key ?? "").trim();
          if (!key) {
            fallbackReply = "I couldn't tell which assumption to remove \u2014 please specify its name.";
            break;
          }
          const { error: removeError } = await removeAssumption(supabase, key);
          if (removeError) {
            console.error("Assumption remove error:");
            fallbackReply = `Sorry, I couldn't remove that assumption. ${removeError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, key } });
          break;
        }
        case "set_escalation_rule": {
          const bulkOut = bulkEsc.outputs.get(functionCall);
          if (bulkOut) {
            executedCalls.push(functionCall);
            functionResults.push(bulkOut);
            break;
          }
          if (bulkEsc.error) {
            fallbackReply = "I couldn't confirm whether the escalation rules were saved.";
            break;
          }
          const assumptionKey = String(args.assumption_key ?? "").trim();
          const escalationPct = Number(args.escalation_pct);
          const triggerMonth = Number(args.trigger_month);
          const startMonth = args.start_month ? String(args.start_month) : null;
          if (!assumptionKey || Number.isNaN(escalationPct) || Number.isNaN(triggerMonth) || triggerMonth < 1 || triggerMonth > 12) {
            fallbackReply = "I couldn't understand that escalation rule \u2014 please specify the assumption, a percentage, and a month (1-12).";
            break;
          }
          const { error: escalationError } = await upsertEscalationRule(
            supabase,
            {
              assumption_key: assumptionKey,
              escalation_pct: escalationPct,
              trigger_month: triggerMonth,
              start_month: startMonth,
            },
            userId
          );
          if (escalationError) {
            console.error("Escalation rule upsert error:");
            fallbackReply = `Sorry, I couldn't save that escalation rule. ${escalationError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: { success: true, assumption_key: assumptionKey, escalation_pct: escalationPct, trigger_month: triggerMonth },
          });
          break;
        }
        case "remove_escalation_rule": {
          const assumptionKey = String(args.assumption_key ?? "").trim();
          if (!assumptionKey) {
            fallbackReply = "I couldn't tell which escalation rule to remove \u2014 please specify the assumption.";
            break;
          }
          const { error: removeError } = await removeEscalationRule(supabase, assumptionKey);
          if (removeError) {
            console.error("Escalation rule remove error:");
            fallbackReply = `Sorry, I couldn't remove that escalation rule. ${removeError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, assumption_key: assumptionKey } });
          break;
        }
        case "set_adjustment": {
          const bulkOut = bulkAdj.outputs.get(functionCall);
          if (!bulkOut) {
            if (bulkAdj.error === "adjustment_write_rejected") {
              fallbackReply = "The database rejected that adjustment. The batch was not saved.";
              break;
            }
            fallbackReply = bulkAdj.error
              ? "I couldn't confirm the final state of that adjustment."
              : "I couldn't understand that adjustment \u2014 please specify the assumption, whether it's an override, pause, or delta, and the date range.";
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push(bulkOut);
          break;
        }
        case "remove_adjustment": {
          const assumptionKey = String(args.assumption_key ?? "").trim();
          if (!assumptionKey) {
            fallbackReply = "I couldn't tell which adjustment to remove \u2014 please specify the assumption.";
            break;
          }
          const onlyStart = args.start_month ? String(args.start_month) : null;
          const { error: removeError } = onlyStart
            ? await supabase.from("adjustments").delete().eq("assumption_key", assumptionKey).eq("start_month", onlyStart)
            : await removeAdjustment(supabase, assumptionKey);
          if (removeError) {
            console.error("Adjustment remove error:");
            fallbackReply = `Sorry, I couldn't remove that adjustment. ${removeError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, assumption_key: assumptionKey } });
          break;
        }
        case "get_spending_breakdown": {
          const outcome = await getSpendingBreakdownFromChat(supabase, args, now);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "analyze_finances": {
          const outcome = await analyzeFinancesFromChat(supabase, chatData, args, now);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "sum_plan": {
          const query = {
            from_month: String(args.from_month ?? ""),
            to_month: String(args.to_month ?? ""),
            ...(args.into_fund ? { into_fund: String(args.into_fund) } : {}),
            ...(args.paid_from_fund ? { paid_from_fund: String(args.paid_from_fund) } : {}),
            ...(args.fund ? { fund: String(args.fund) } : {}),
            ...(args.category ? { category: String(args.category) } : {}),
            ...(Array.isArray(args.item_keys) ? { item_keys: args.item_keys.map((k: any) => String(k)) } : {}),
            ...(args.type === "income" || args.type === "cost" || args.type === "all" ? { type: args.type } : {}),
          };
          const outcome = sumPlan(await getBaseInputs(), query);
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome });
          break;
        }
        case "simulate_plan": {
          const rawChanges = Array.isArray(args.changes) ? args.changes : [];
          if (rawChanges.length === 0) {
            fallbackReply = 'What should I change in the scenario? For example "keep SadaPay at 95,000 from January 2027".';
            break;
          }
          const inputs = await getBaseInputs();
          const focus = [
            ...(Array.isArray(args.focus_months) ? args.focus_months.map((m: any) => String(m)) : []),
            ...(args.focus_month ? [String(args.focus_month)] : []),
          ];
          const report = simulate(inputs, rawChanges, {
            months: args.months !== void 0 && args.months !== null ? Number(args.months) : 24,
            focusMonths: focus,
          });
          if (report.scenario_applied.length === 0) {
            fallbackReply = `I couldn't set up that scenario: ${report.errors.join("; ") || "no valid change"}. Nothing was changed.`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: report });
          break;
        }
        case "get_projection_summary": {
          const months = args.months !== void 0 && args.months !== null ? Number(args.months) : 24;
          const focusMonth = args.focus_month ? String(args.focus_month) : null;
          const projectionResult = buildProjection(
            await getBaseInputs(),
            {
              months: Number.isNaN(months) ? 24 : months,
              startMonth: "2026-08-01",
            },
            now
          );
          const { projections: projections2, starting_cash_balance } = projectionResult;
          const endingProjection = projections2[projections2.length - 1] ?? null;
          const lowestBalanceMonth = projections2.reduce(
            (lowest: any, p: any) => (lowest === null || p.cash_balance < lowest.cash_balance ? p : lowest),
            null
          );
          const focusProjection = focusMonth ? projections2.find((p: any) => p.month === focusMonth) ?? null : null;
          const wantedMonths = new Set(
            (Array.isArray(args.focus_months) ? args.focus_months : []).map((m: any) => String(m).slice(0, 7))
          );
          executedCalls.push(functionCall);
          functionResults.push({
            output: {
              starting_cash_balance,
              ending_cash_balance: endingProjection?.cash_balance ?? starting_cash_balance,
              lowest_balance_month: lowestBalanceMonth
                ? { month: lowestBalanceMonth.month, cash_balance: lowestBalanceMonth.cash_balance }
                : null,
              months_projected: projectionResult.months,
              monthly: projections2.slice(0, 36).map((p: any) => ({
                month: p.month.slice(0, 7),
                income: Math.round(p.income),
                spending: Math.round(p.spending),
                costs: Math.round(p.costs),
                ...(p.funds_net !== 0 ? { funds_net: Math.round(p.funds_net) } : {}),
                ...(p.funds_total !== 0 ? { funds_total: Math.round(p.funds_total) } : {}),
                cash_balance: Math.round(p.cash_balance),
              })),
              focus_month_items: (
                focusProjection ? [focusProjection] : projections2.filter((p: any) => wantedMonths.has(p.month.slice(0, 7)))
              ).map((p: any) => ({
                month: p.month,
                costs: p.line_items
                  .filter((li: any) => li.type === "cost")
                  .map((li: any) => ({ label: li.label, category: li.category, amount: li.final_value })),
              })),
              focus_month_detail: focusProjection
                ? {
                    month: focusProjection.month,
                    income: focusProjection.income,
                    costs: focusProjection.costs,
                    net: focusProjection.net,
                    cash_balance: focusProjection.cash_balance,
                  }
                : null,
            },
          });
          break;
        }
        case "delete_bucket": {
          const bucketName = String(args.bucket_name ?? "").trim();
          if (!bucketName) {
            fallbackReply = "I couldn't tell which fund to delete \u2014 please give its name.";
            break;
          }
          const outcome = await deleteBucketByName(supabase, bucketName, args.confirm === true);
          if (outcome.ok) {
            executedCalls.push(functionCall);
            functionResults.push({ output: outcome.value });
          } else if (outcome.status === 409) {
            const summary = outcome.summary;
            fallbackReply = [
              `Deleting "${bucketName}" removes its PKR ${summary.balance} balance and history.`,
              `It also unlinks ${summary.paying_items.length} expense items, ${summary.saving_items.length} savings items, and ${summary.goals.length} goals.`,
              "Do you want to delete this fund?",
            ].join(" ");
          } else if (outcome.status === 404) {
            fallbackReply = `There's no fund called "${bucketName}", so nothing was deleted.`;
          } else {
            fallbackReply = `Sorry, I couldn't delete that fund. ${outcome.error}`;
          }
          break;
        }
        case "create_bucket": {
          const name = String(args.name ?? "").trim();
          const description = args.description ? String(args.description).trim() : null;
          const monthlyContribution =
            args.monthly_contribution !== void 0 && args.monthly_contribution !== null ? Number(args.monthly_contribution) : 0;
          if (!name || Number.isNaN(monthlyContribution)) {
            fallbackReply = "I couldn't understand that bucket \u2014 please specify a name.";
            break;
          }
          const { error: bucketError } = await createBucket(supabase, {
            name,
            description,
            monthly_contribution: monthlyContribution,
            user_id: userId,
          });
          if (bucketError) {
            console.error("Bucket create error:");
            fallbackReply = `Sorry, I couldn't create that bucket. ${bucketError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, name, monthly_contribution: monthlyContribution } });
          break;
        }
        case "contribute_to_bucket": {
          const bucketName = String(args.bucket_name ?? "").trim();
          const amount = Number(args.amount);
          const reason = args.reason ? String(args.reason) : null;
          const date = args.date ? String(args.date) : null;
          if (!bucketName || Number.isNaN(amount)) {
            fallbackReply = "I couldn't understand that contribution \u2014 please specify the bucket and an amount.";
            break;
          }
          const { data: contributed, error: contributeError } = await contributeToBucket(supabase, {
            name: bucketName,
            amount,
            reason,
            date,
          });
          if (contributeError) {
            console.error("Bucket contribute error:");
            fallbackReply = `Sorry, I couldn't add that to the bucket. ${contributeError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, bucket: contributed } });
          break;
        }
        case "draw_from_bucket": {
          const bucketName = String(args.bucket_name ?? "").trim();
          const amount = Number(args.amount);
          const reason = args.reason ? String(args.reason) : null;
          const date = args.date ? String(args.date) : null;
          if (!bucketName || Number.isNaN(amount)) {
            fallbackReply = "I couldn't understand that draw \u2014 please specify the bucket and an amount.";
            break;
          }
          const { data: drawn, error: drawError } = await drawFromBucket(supabase, {
            name: bucketName,
            amount,
            reason,
            date,
          });
          if (drawError) {
            console.error("Bucket draw error:");
            fallbackReply = `Sorry, I couldn't draw from that bucket. ${drawError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, bucket: drawn } });
          break;
        }
        case "delete_transaction": {
          const finder = finderFromArgs(args);
          const keepOne = args.keep_one === true;
          if (finder.date && !ISO_DATE_RE5.test(finder.date)) {
            fallbackReply = "I couldn't understand that date \u2014 nothing was deleted. Please give a specific date.";
            break;
          }
          if (finder.amount !== null && Number.isNaN(finder.amount)) {
            finder.amount = null;
          }
          const { data: matches, error: findError } = await findTransactions(supabase, finder);
          if (findError || !matches) {
            fallbackReply = `I couldn't tell which transaction to delete, so nothing was deleted. ${findError?.message ?? ""}`.trim();
            break;
          }
          const plan = planDelete(matches, { keepOne });
          if (plan.action === "none") {
            fallbackReply = "I couldn't find a matching transaction, so nothing was deleted.";
            break;
          }
          if (plan.action === "too_many") {
            fallbackReply = "That matches more than 25 transactions, so nothing was deleted. Please narrow it down with a date or amount.";
            break;
          }
          if (plan.action === "clarify") {
            fallbackReply = clarifyReply(plan.rows, "deleted");
            break;
          }
          const { data: removed, error: deleteError } = await deleteTransactions(supabase, plan.rows, userId);
          if (deleteError || !removed) {
            console.error("Transaction delete error:");
            fallbackReply = `The delete was NOT performed \u2014 I couldn't record the undo history first, so nothing was removed. ${deleteError?.message ?? ""}`.trim();
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: {
              success: true,
              deleted_count: removed.length,
              deleted: removed.map((t: any) => ({ id: t.id, date: t.date, merchant: t.merchant, amount: t.amount })),
              undo_available: true,
              note: 'The user can say "undo that delete" to restore these.',
            },
          });
          break;
        }
        case "update_transaction": {
          const finder = finderFromArgs(args);
          const changes: Record<string, any> = {};
          if (args.new_merchant) changes.merchant = String(args.new_merchant).trim();
          if (args.new_category) changes.category = String(args.new_category).trim();
          if (args.new_date) changes.date = String(args.new_date).trim();
          if (args.new_notes) changes.notes = String(args.new_notes);
          if (args.new_amount !== void 0 && args.new_amount !== null) changes.amount = Number(args.new_amount);
          if (args.new_person !== void 0 && args.new_person !== null && String(args.new_person).trim() !== "") {
            const who = await resolvePersonName(supabase, String(args.new_person).trim());
            if (!who.ok) {
              fallbackReply = `I couldn't change who that is for: ${who.error}.`;
              break;
            }
            changes.person = who.value;
          }
          if (args.new_kind) {
            const newKind = String(args.new_kind).trim();
            if (!isTxKind(newKind)) {
              fallbackReply = `A transaction's kind has to be one of: ${TX_KINDS.join(", ")}.`;
              break;
            }
            changes.kind = newKind;
          }
          if (Object.keys(changes).length === 0) {
            fallbackReply = "I need to know what to change \u2014 please say the new merchant, amount, category, kind, date or notes.";
            break;
          }
          if (changes.amount !== void 0 && Number.isNaN(changes.amount)) {
            fallbackReply = "I couldn't understand the new amount \u2014 please give a number.";
            break;
          }
          if (changes.date !== void 0 && !ISO_DATE_RE5.test(changes.date)) {
            fallbackReply = "I couldn't understand the new date \u2014 please give a specific date.";
            break;
          }
          if (finder.date && !ISO_DATE_RE5.test(finder.date)) {
            fallbackReply = "I couldn't understand that date \u2014 please give a specific date.";
            break;
          }
          if (finder.amount !== null && Number.isNaN(finder.amount)) {
            finder.amount = null;
          }
          const { data: matches, error: findError } = await findTransactions(supabase, finder);
          if (findError || !matches) {
            fallbackReply = `I couldn't tell which transaction to edit. ${findError?.message ?? ""}`.trim();
            break;
          }
          if (matches.length === 0) {
            fallbackReply = "I couldn't find a matching transaction to edit.";
            break;
          }
          if (matches.length > 1) {
            fallbackReply = clarifyReply(matches, "changed");
            break;
          }
          const resolved = await resolveUpdateChanges(supabase, matches[0], changes);
          if (!resolved.ok) {
            fallbackReply = `I couldn't change that transaction: ${resolved.error}.`;
            break;
          }
          const { data: updated, error: updateError } = await updateTransaction(supabase, matches[0].id, resolved.value);
          if (updateError || !updated) {
            console.error("Transaction update error:");
            fallbackReply = `Sorry, I couldn't update that transaction. ${updateError?.message ?? ""}`.trim();
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: { success: true, id: matches[0].id, before: updated.before, after: updated.after },
          });
          break;
        }
        case "undo_delete_transaction": {
          const { data: undone, error: undoError } = await undoLastDelete(supabase, userId);
          if (undoError || !undone) {
            console.error("Transaction undo error:");
            fallbackReply = `I couldn't undo a delete. ${undoError?.message ?? ""}`.trim();
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: {
              success: true,
              restored_count: undone.restored.length,
              restored: undone.restored.map((t: any) => ({ id: t.id, date: t.date, merchant: t.merchant, amount: t.amount })),
              already_present: undone.skipped.map((t: any) => ({ id: t.id, date: t.date, merchant: t.merchant, amount: t.amount })),
            },
          });
          break;
        }
        case "set_bucket_balance": {
          const bucketName = String(args.bucket_name ?? "").trim();
          const balance = args.balance !== void 0 && args.balance !== null ? Number(args.balance) : NaN;
          const reason = args.reason ? String(args.reason) : null;
          if (!bucketName || Number.isNaN(balance)) {
            fallbackReply = "I couldn't understand that balance correction \u2014 please specify the bucket and the new total balance.";
            break;
          }
          const { data: corrected, error: correctError } = await setBucketBalance(supabase, {
            name: bucketName,
            balance,
            reason,
            date: null,
          });
          if (correctError || !corrected) {
            console.error("Bucket set balance error:");
            fallbackReply = `Sorry, I couldn't set that bucket's balance. ${correctError?.message ?? ""}`.trim();
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, ...corrected } });
          break;
        }
        case "set_goal": {
          const name = String(args.name ?? "").trim();
          const targetAmount = args.target_amount !== void 0 && args.target_amount !== null ? Number(args.target_amount) : NaN;
          const description = args.description ? String(args.description).trim() : void 0;
          const horizon = args.horizon ? String(args.horizon).trim() : void 0;
          const currentAmount = args.current_amount !== void 0 && args.current_amount !== null ? Number(args.current_amount) : void 0;
          const targetDate = args.target_date ? String(args.target_date).trim() : void 0;
          const bucketName = args.bucket_name ? String(args.bucket_name).trim() : void 0;
          const monthlyContribution =
            args.monthly_contribution !== void 0 && args.monthly_contribution !== null ? Number(args.monthly_contribution) : void 0;
          const fundsAssumptionKey = args.funds_assumption_key ? String(args.funds_assumption_key).trim() : void 0;
          const contributionKey =
            args.contribution_assumption_key === void 0
              ? void 0
              : args.contribution_assumption_key
                ? String(args.contribution_assumption_key).trim()
                : null;
          const afterGoal =
            args.after_goal === void 0 ? void 0 : args.after_goal ? String(args.after_goal).trim() : null;
          if (!name || (currentAmount !== void 0 && Number.isNaN(currentAmount))) {
            fallbackReply = "I couldn't understand that goal \u2014 please specify a name.";
            break;
          }
          if (args.target_amount !== void 0 && args.target_amount !== null && Number.isNaN(targetAmount)) {
            fallbackReply = "I couldn't understand that target amount \u2014 please give a number.";
            break;
          }
          if (monthlyContribution !== void 0 && (Number.isNaN(monthlyContribution) || monthlyContribution < 0)) {
            fallbackReply = "A monthly contribution must be a number of zero or more.";
            break;
          }
          if (horizon !== void 0 && horizon !== "short" && horizon !== "long") {
            fallbackReply = "A goal's horizon must be short-term or long-term.";
            break;
          }
          if (targetDate !== void 0 && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
            fallbackReply = "I couldn't understand that target date \u2014 please give a specific date.";
            break;
          }
          const { error: goalError } = await upsertGoal(supabase, {
            user_id: userId,
            name,
            description,
            horizon,
            target_amount: Number.isNaN(targetAmount) ? void 0 : targetAmount,
            current_amount: currentAmount,
            target_date: targetDate,
            bucket_name: bucketName,
            monthly_contribution: monthlyContribution,
            funds_assumption_key: fundsAssumptionKey,
            contribution_assumption_key: contributionKey,
            after_goal: afterGoal,
          });
          if (goalError) {
            console.error("Goal upsert error:");
            fallbackReply = goalError.message.includes("is required")
              ? `I need a target amount to create the "${name}" goal \u2014 how much do you want to reach?`
              : `Sorry, I couldn't save that goal. ${goalError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({
            output: {
              success: true,
              name,
              target_amount: Number.isNaN(targetAmount) ? null : targetAmount,
              horizon: horizon ?? null,
              current_amount: currentAmount ?? null,
              target_date: targetDate ?? null,
              bucket_name: bucketName ?? null,
              monthly_contribution: monthlyContribution ?? null,
              funds_assumption_key: fundsAssumptionKey ?? null,
              contribution_assumption_key: contributionKey === void 0 ? "unchanged" : contributionKey,
              after_goal: afterGoal === void 0 ? "unchanged" : afterGoal,
            },
          });
          break;
        }
        case "remove_goal": {
          const name = String(args.name ?? "").trim();
          if (!name) {
            fallbackReply = "I couldn't tell which goal to remove \u2014 please specify its name.";
            break;
          }
          const { error: removeError } = await removeGoal(supabase, name);
          if (removeError) {
            console.error("Goal remove error:");
            fallbackReply = `Sorry, I couldn't remove that goal. ${removeError.message}`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: { success: true, name } });
          break;
        }
        case "set_category_rule": {
          const outcome = await setCategoryRule(supabase, args, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "delete_category_rule": {
          const outcome = await deleteCategoryRule(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "add_person": {
          const outcome = await addPersonFromChat(supabase, args, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "tag_transactions": {
          const outcome = await tagTransactionsFromChat(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "record_person_transfer": {
          const outcome = await recordPersonTransferFromChat(supabase, args, now, "received", userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "record_repayment": {
          const outcome = await recordRepaymentFromChat(supabase, args, now, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "get_person_summary": {
          const outcome = await getPersonSummaryFromChat(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "set_category_budget": {
          const outcome = await setCategoryBudgetFromChat(supabase, args, userId);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "create_category": {
          const { monthly_budget: _ignoredBudget, ...categoryArgs } = args;
          const outcome = await createCategoryWithRules(supabase, { ...categoryArgs, user_id: userId });
          if (!outcome.ok) {
            fallbackReply = `I couldn't create that category: ${outcome.error}.`;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "delete_budget": {
          const outcome = await deleteBudgetFromChat(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "rename_category": {
          const outcome = await renameCategoryFromChat(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        case "delete_category": {
          const outcome = await deleteCategoryFromChat(supabase, args);
          if (!outcome.ok) {
            fallbackReply = outcome.reply;
            break;
          }
          executedCalls.push(functionCall);
          functionResults.push({ output: outcome.output });
          break;
        }
        default:
          break;
      }
    } catch (toolErr) {
      console.error(`${functionCall.name} tool execution error:`);
      if (isSubrequestError(toolErr)) outOfBudget = true;
      if (!isReadOnlyTool(functionCall.name)) uncertainWrite = true;
      fallbackReply = isReadOnlyTool(functionCall.name)
        ? FALLBACK_TOOL_ERROR_REPLY
        : "I couldn't confirm the outcome of this action.";
    }
    if (fallbackReply && /too many subrequests/i.test(fallbackReply)) {
      outOfBudget = true;
      if (!isReadOnlyTool(functionCall.name)) uncertainWrite = true;
      fallbackReply = isReadOnlyTool(functionCall.name)
        ? "The lookup reached this request's limit."
        : "I couldn't confirm the outcome of this action.";
    }
    const resultIndex = executedCalls.indexOf(functionCall);
    if (resultIndex >= 0 && functionResults[resultIndex]?.output?.success === false) {
      executedCalls.splice(resultIndex, 1);
      const [failedResult] = functionResults.splice(resultIndex, 1);
      fallbackReply = typeof failedResult.output.error === "string" ? failedResult.output.error : FALLBACK_TOOL_ERROR_REPLY;
    }
    if (!executedCalls.includes(functionCall)) {
      failures.set(functionCall, fallbackReply ?? FALLBACK_TOOL_ERROR_REPLY);
    } else if (readKey !== undefined && functionResults.at(-1)?.output?.success !== false) {
      readResults?.set(readKey, functionResults.at(-1));
    }
  }
  fallbackReply = failures.values().next().value ?? null;

  const outcomes: ChatToolOutcome[] = functionCalls.map((call) => {
    const identity = { callId: call.callId, name: call.name };
    const index = executedCalls.indexOf(call);
    if (index >= 0) return { ...identity, status: "success", result: functionResults[index].output };
    if (skippedCalls.includes(call)) {
      return { ...identity, status: "skipped", reason: "request_lookup_limit" };
    }
    return { ...identity, status: "failed", reason: failures.get(call) ?? FALLBACK_TOOL_ERROR_REPLY };
  });

  if (uncertainWrite && userId) invalidateUserCache(userId);

  if (executedCalls.length === 0) {
    const emptyResults = functionCalls.map((fc) =>
      skippedCalls.includes(fc)
        ? { output: { success: false, not_run: true, error: "NOT RUN: request lookup limit reached." } }
        : { output: { success: false, error: failures.get(fc) ?? FALLBACK_TOOL_ERROR_REPLY } }
    );
    return {
      executedCalls,
      functionResults,
      allCallResults: emptyResults,
      outcomes,
      skippedCalls,
      fallbackReply,
      reply: [
        ...new Set(failures.values()),
        skippedCalls.length > 0 ? partialReport([], skippedCalls) : "",
      ].filter(Boolean).join("\n\n") || FALLBACK_TOOL_ERROR_REPLY,
    };
  }

  const cacheInvalidating = getCacheInvalidationTools();
  if (userId && executedCalls.some((fc) => cacheInvalidating.has(fc.name))) {
    invalidateUserCache(userId);
  }

  if (impactCtx && budget.remaining >= 7) {
    await finishPlanImpact(
      impactCtx,
      () => reloadInputs(supabase, chatData, tablesTouchedBy(executedCalls.map((fc) => fc.name)), now),
      executedCalls,
      functionResults,
      now
    );
  }

  const allCallResults = functionCalls.map((functionCall) => {
    const executedIndex = executedCalls.indexOf(functionCall);
    if (executedIndex !== -1) return functionResults[executedIndex];
    if (skippedCalls.includes(functionCall)) {
      return { output: { success: false, not_run: true, error: "NOT RUN: request lookup limit reached." } };
    }
    return { output: { success: false, error: failures.get(functionCall) ?? FALLBACK_TOOL_ERROR_REPLY } };
  });

  if (skipFinalAnswer && skippedCalls.length === 0) {
    return {
      executedCalls,
      functionResults,
      allCallResults,
      outcomes,
      skippedCalls,
      fallbackReply,
      reply: "",
    };
  }

  const withNote = (text5: string) =>
    skippedCalls.length > 0 ? `${text5}\n\n${partialReport(executedCalls, skippedCalls)}` : text5;

  const fallbackSummary = () => [
    actionReceipt(outcomes),
    readOnlyFallback(executedCalls, functionResults),
    ...new Set(failures.values()),
  ].filter(Boolean).join("\n\n") || FALLBACK_TOOL_ERROR_REPLY;

  if (functionCalls.some((call) => !isReadOnlyTool(call.name)) && (failures.size || skippedCalls.length || hasExcludedCalls)) {
    return {
      executedCalls,
      functionResults,
      allCallResults,
      outcomes,
      skippedCalls,
      fallbackReply,
      reply: withNote(fallbackSummary()),
    };
  }

  try {
    const reply = await finalAnswer({
      readOnly: executedCalls.every((fc) => isReadOnlyTool(fc.name)),
      continueChat: () =>
        chatSession
          ? withTimeout(continueChatAfterFunctionCall(chatSession, functionCalls, allCallResults, systemInstruction, budget), 6e4)
          : Promise.resolve(""),
      stateless: () =>
        withTimeout(
          answerFromToolResults(genai, { question: userMessage, calls: executedCalls, results: functionResults, budget }),
          6e4
        ),
      canSpend: () => budget.remaining >= 1,
    });
    return {
      executedCalls,
      functionResults,
      allCallResults,
      outcomes,
      skippedCalls,
      fallbackReply,
      reply: withNote(reply || fallbackSummary()),
    };
  } catch (confirmErr) {
    console.error("Function result confirmation error:");
    return {
      executedCalls,
      functionResults,
      allCallResults,
      outcomes,
      skippedCalls,
      fallbackReply,
      reply: withNote(fallbackSummary()),
    };
  }
}
