import { round1, round25 } from "./format";
import { BUDGET_WARN_PCT, NEGATIVE_BALANCE_HORIZON_MONTHS, PACE_MIN_DAYS } from "./insightsConfig";
import { isMissingColumnError, isOwnExpense } from "./kinds";
import { addMonths, daysInMonth, karachiMonthStart, karachiToday, monthKey, monthStartOf } from "./months";
import { runProjection } from "./projection";

var PLAN_NOTE = "Logged transactions cover only part of planned costs (fixed items like rent are never logged), so a gap here is expected.";
export const UNLINKED_PLAN_CATEGORY = "general";
export const normalizeCategory = (category) => (category ?? "").trim().toLowerCase();
export function computeActualVsBudget(input) {
  const { budgets: budgets2, month, today } = input;
  const monthPrefix = month.slice(0, 7);
  const monthTx = input.transactions.filter((t) => isOwnExpense(t) && t.date.slice(0, 7) === monthPrefix);
  const isCurrentMonth = today.slice(0, 7) === monthPrefix;
  const byCategory = new Map();
  let totalLogged = 0;
  let uncategorizedCount = 0;
  for (const t of monthTx) {
    const key = normalizeCategory(t.category);
    const amount = Number(t.amount);
    totalLogged += amount;
    if (key === "" || key === "uncategorized") uncategorizedCount++;
    const entry = byCategory.get(key) ?? { display: (t.category ?? "").trim() || "Uncategorized", amount: 0, count: 0 };
    entry.amount += amount;
    entry.count += 1;
    byCategory.set(key, entry);
  }
  let pace = null;
  if (isCurrentMonth) {
    const dim = daysInMonth(month);
    const dayOfMonth = Number(today.slice(8, 10));
    pace = { days_elapsed: dayOfMonth, days_in_month: dim, elapsed_fraction: dayOfMonth / dim };
  }
  const budgetKeys = new Set();
  const budgetRows = budgets2.map((b) => {
    const isGroup = !!b.categories && b.categories.length > 0;
    const keys = isGroup ? b.categories.map(normalizeCategory) : [normalizeCategory(b.category)];
    for (const k of keys) budgetKeys.add(k);
    const limit = Number(b.monthly_limit);
    const matches = keys.map((k) => byCategory.get(k)).filter((m) => m !== void 0);
    const match3 = matches.length > 0 ? matches : void 0;
    const spent = round25(matches.reduce((s, m) => s + m.amount, 0));
    let status = "ok";
    if (spent > limit) status = "over";
    else if (spent > 0 && spent >= limit * BUDGET_WARN_PCT) status = "warning";
    let budgetPace = null;
    if (pace) {
      const projected = pace.days_elapsed >= PACE_MIN_DAYS ? round25(spent / pace.elapsed_fraction) : null;
      budgetPace = {
        ...pace,
        elapsed_fraction: round25(pace.elapsed_fraction),
        projected_month_end: projected,
        pace_status: projected === null ? null : projected > limit ? "projected_over" : "on_pace"
      };
    }
    return {
      category: b.category,
      limit,
      spent,
      pct: limit > 0 ? round1(spent / limit * 100) : 0,
      status,
      tracked: match3 !== void 0,
      pace: budgetPace,
      source: b.source ?? "budget",
      ...b.source === "plan" && b.items ? { items: b.items } : {},
      ...isGroup ? { categories: b.categories } : {}
    };
  });
  const unbudgeted = [...byCategory.entries()].filter(([key]) => !budgetKeys.has(key)).map(([, v]) => ({ category: v.display, amount: round25(v.amount), count: v.count })).sort((a, b) => b.amount - a.amount);
  return {
    month,
    is_current_month: isCurrentMonth,
    budgets: budgetRows,
    unbudgeted,
    uncategorized_count: uncategorizedCount,
    total_logged: round25(totalLogged),
    plan_vs_logged: {
      planned_costs: input.plannedCosts ?? null,
      logged_spend: round25(totalLogged),
      partial_coverage: true,
      note: PLAN_NOTE
    }
  };
}
export function plannedCostsFor(projections2, month) {
  const entry = projections2.find((p) => monthKey(p.month) === monthKey(month));
  return entry ? Math.round((entry.costs - (entry.fund_savings ?? 0)) * 100) / 100 : null;
}
export async function fetchBudgetRows(supabase) {
  const { data, error } = await supabase.from("budgets").select("category, monthly_limit");
  if (error) throw new Error(`Failed to fetch budgets: ${error.message}`);
  return data ?? [];
}
function planBudgetsFromLineItems(lineItems) {
  const claimed = new Set();
  const groups = [];
  for (const li of lineItems) {
    if (li.type !== "cost" || li.into_bucket || !li.spend_categories || li.spend_categories.length === 0) continue;
    const amount = Number(li.final_value) + Number(li.fund_paid ?? 0);
    if (!(amount > 0)) continue;
    const covered = [];
    for (const raw2 of li.spend_categories) {
      const name = (raw2 ?? "").trim();
      const key = normalizeCategory(name);
      if (key === "" || key === UNLINKED_PLAN_CATEGORY || key === "uncategorized" || claimed.has(key)) continue;
      claimed.add(key);
      covered.push(name);
    }
    if (covered.length === 0) continue;
    groups.push({
      category: li.label,
      monthly_limit: round25(amount),
      source: "plan",
      items: [{ key: li.key, label: li.label, amount }],
      categories: covered
    });
  }
  const byCategory = new Map();
  for (const li of lineItems) {
    if (li.type !== "cost" || li.into_bucket) continue;
    if (li.spend_categories && li.spend_categories.length > 0) continue;
    const key = normalizeCategory(li.category);
    if (key === "" || key === UNLINKED_PLAN_CATEGORY || claimed.has(key)) continue;
    const amount = Number(li.final_value) + Number(li.fund_paid ?? 0);
    const entry = byCategory.get(key) ?? { display: li.category.trim(), total: 0, items: [] };
    entry.total += amount;
    entry.items.push({ key: li.key, label: li.label, amount });
    byCategory.set(key, entry);
  }
  const perCategory = [...byCategory.values()].filter((e) => e.total > 0).map((e) => ({
    category: e.display,
    monthly_limit: round25(e.total),
    source: "plan",
    items: e.items
  }));
  return [...groups, ...perCategory];
}
function mergeBudgets(plan, legacy) {
  const planKeys = new Set(plan.flatMap((b) => [normalizeCategory(b.category), ...(b.categories ?? []).map(normalizeCategory)]));
  const fallback = legacy.filter((b) => !planKeys.has(normalizeCategory(b.category))).map((b) => ({ category: b.category, monthly_limit: b.monthly_limit, source: "budget" }));
  return [...plan, ...fallback];
}
function inProjectionWindow(month, now = new Date()) {
  const currentMonth = karachiMonthStart(now);
  return monthKey(month) >= monthKey(currentMonth) && monthKey(month) < monthKey(addMonths(currentMonth, NEGATIVE_BALANCE_HORIZON_MONTHS));
}
export async function effectiveBudgets(supabase, month, now = new Date(), preloaded = {}) {
  const legacyP = preloaded.legacy ? Promise.resolve(preloaded.legacy) : fetchBudgetRows(supabase);
  let projectionsP = Promise.resolve(null);
  if (inProjectionWindow(month, now)) {
    projectionsP = preloaded.projections ? Promise.resolve(preloaded.projections) : runProjection(supabase, { months: NEGATIVE_BALANCE_HORIZON_MONTHS, startMonth: karachiMonthStart(now) }).then((r) => r.projections);
  }
  const [legacy, projections2] = await Promise.all([legacyP, projectionsP]);
  const entry = projections2?.find((p) => monthKey(p.month) === monthKey(month));
  return mergeBudgets(entry ? planBudgetsFromLineItems(entry.line_items) : [], legacy);
}
export async function fetchTransactionsBetween(supabase, fromInclusive, toExclusive) {
  const run = (columns) => supabase.from("transactions").select(columns).gte("date", fromInclusive).lt("date", toExclusive).order("date", { ascending: false }).limit(5e3);
  let res = await run("amount, merchant, category, date, kind, person");
  if (res.error && isMissingColumnError(res.error)) res = await run("amount, merchant, category, date, kind");
  if (res.error) throw new Error(`Failed to fetch transactions: ${res.error.message}`);
  return res.data ?? [];
}
export async function getActualVsBudget(supabase, month, now = new Date()) {
  const projectionP = inProjectionWindow(month, now) ? runProjection(supabase, { months: NEGATIVE_BALANCE_HORIZON_MONTHS, startMonth: karachiMonthStart(now) }).then((r) => r.projections) : Promise.resolve(null);
  const [projections2, transactions2] = await Promise.all([projectionP, fetchTransactionsBetween(supabase, month, addMonths(month, 1))]);
  const budgets2 = await effectiveBudgets(supabase, month, now, projections2 ? { projections: projections2 } : {});
  const plannedCosts = projections2 ? plannedCostsFor(projections2, month) : null;
  return computeActualVsBudget({ budgets: budgets2, transactions: transactions2, month: monthStartOf(month), today: karachiToday(now), plannedCosts });
}
