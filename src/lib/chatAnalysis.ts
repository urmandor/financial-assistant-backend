import { computeActualVsBudget, effectiveBudgets, fetchTransactionsBetween, normalizeCategory } from "./actuals";
import { round1, round25 } from "./format";
import { isMissingColumnError, isOwnExpense, isOwnIncome } from "./kinds";
import { addDays, addMonths, daysBetween, karachiMonthStart, karachiToday, monthKey } from "./months";
import { buildProjection, loadProjectionInputs } from "./projection";
import { SIM_DEFAULT_START } from "./simulate";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BREAKDOWN_ROWS = 1000;

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function summarizeRows(txs: any[], limitMerchants = 10) {
  const byCategoryMap = new Map<string, { category: string; amount: number; count: number }>();
  const byMerchantMap = new Map<string, { merchant: string; amount: number; count: number }>();
  let total = 0;

  for (const t of txs) {
    const amount = Number(t.amount ?? 0);
    total += amount;

    const catRaw = (t.category ?? "").trim() || "Uncategorized";
    const catKey = normalizeCategory(catRaw) || "uncategorized";
    const catEntry = byCategoryMap.get(catKey) ?? { category: catRaw, amount: 0, count: 0 };
    catEntry.amount += amount;
    catEntry.count += 1;
    byCategoryMap.set(catKey, catEntry);

    const merchRaw = (t.merchant ?? "").trim() || "Unknown";
    const merchKey = merchRaw.toLowerCase();
    const merchEntry = byMerchantMap.get(merchKey) ?? { merchant: merchRaw, amount: 0, count: 0 };
    merchEntry.amount += amount;
    merchEntry.count += 1;
    byMerchantMap.set(merchKey, merchEntry);
  }

  const totalRounded = round25(total);
  const by_category = [...byCategoryMap.values()]
    .map((c) => ({
      category: c.category,
      amount: round25(c.amount),
      count: c.count,
      share_pct: totalRounded > 0 ? round1((c.amount / totalRounded) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  const top_merchants = [...byMerchantMap.values()]
    .map((m) => ({ merchant: m.merchant, amount: round25(m.amount), count: m.count }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limitMerchants);

  return {
    total_amount: totalRounded,
    transaction_count: txs.length,
    by_category,
    top_merchants,
  };
}

async function queryTransactionsWindow(
  supabase: any,
  fromInclusive: string,
  toExclusive: string,
  filters: { category?: string; merchantContains?: string }
) {
  const run = (cols: string) => {
    let q = supabase
      .from("transactions")
      .select(cols)
      .gte("date", fromInclusive)
      .lt("date", toExclusive)
      .order("date", { ascending: false })
      .limit(MAX_BREAKDOWN_ROWS);
    if (filters.category) q = q.ilike("category", filters.category);
    if (filters.merchantContains) q = q.ilike("merchant", `%${escapeLike(filters.merchantContains)}%`);
    return q;
  };

  let res = await run("id, amount, merchant, category, date, kind, person");
  if (res.error && isMissingColumnError(res.error)) {
    res = await run("id, amount, merchant, category, date, kind");
  }
  return res;
}

export async function getSpendingBreakdownFromChat(
  supabase: any,
  args: Record<string, any>,
  now: Date = new Date()
): Promise<{ ok: boolean; output?: any; reply?: string }> {
  const currentMonth = karachiMonthStart(now);
  const from = args.from ? String(args.from).trim() : currentMonth;
  const toInclusive = args.to ? String(args.to).trim() : karachiToday(now);

  if (!ISO_DATE_RE.test(from) || !ISO_DATE_RE.test(toInclusive) || from > toInclusive) {
    return { ok: false, reply: "Please provide valid dates (YYYY-MM-DD) with the start date not after the end date." };
  }

  const toExclusive = addDays(toInclusive, 1);
  const category = args.category ? String(args.category).trim() : undefined;
  const merchantContains = args.merchant_contains ? String(args.merchant_contains).trim() : undefined;
  const kindFilter = args.kind === "income" || args.kind === "all" ? args.kind : "expense";
  const comparePrevious = args.compare_previous !== false;

  const spanDays = Math.max(1, daysBetween(from, toExclusive));
  const prevFrom = addDays(from, -spanDays);
  const prevToExclusive = from;

  const [currRes, prevRes] = await Promise.all([
    queryTransactionsWindow(supabase, from, toExclusive, { category, merchantContains }),
    comparePrevious
      ? queryTransactionsWindow(supabase, prevFrom, prevToExclusive, { category, merchantContains })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (currRes.error) {
    return { ok: false, reply: `Sorry, I couldn't read those transactions. ${currRes.error.message}` };
  }

  const filterByKind = (rows: any[]) =>
    rows.filter((t) => {
      if (kindFilter === "income") return isOwnIncome(t);
      if (kindFilter === "expense") return isOwnExpense(t);
      return isOwnExpense(t) || isOwnIncome(t);
    });

  const currentRows = filterByKind(currRes.data ?? []);
  const currentSummary = summarizeRows(currentRows);

  let comparison: any = null;
  if (comparePrevious && !prevRes.error) {
    const prevRows = filterByKind(prevRes.data ?? []);
    const prevSummary = summarizeRows(prevRows);
    const changeAmount = round25(currentSummary.total_amount - prevSummary.total_amount);
    const changePct =
      prevSummary.total_amount > 0
        ? round1((changeAmount / prevSummary.total_amount) * 100)
        : null;

    const prevCatMap = new Map(prevSummary.by_category.map((c) => [normalizeCategory(c.category), c.amount]));
    const category_changes = currentSummary.by_category
      .map((c) => {
        const prevAmt = prevCatMap.get(normalizeCategory(c.category)) ?? 0;
        const delta = round25(c.amount - prevAmt);
        return {
          category: c.category,
          current: c.amount,
          previous: prevAmt,
          change_amount: delta,
          change_pct: prevAmt > 0 ? round1((delta / prevAmt) * 100) : null,
        };
      })
      .sort((a, b) => Math.abs(b.change_amount) - Math.abs(a.change_amount))
      .slice(0, 8);

    comparison = {
      previous_from: prevFrom,
      previous_to: addDays(prevToExclusive, -1),
      previous_total: prevSummary.total_amount,
      previous_count: prevSummary.transaction_count,
      change_amount: changeAmount,
      change_pct: changePct,
      category_changes,
    };
  }

  return {
    ok: true,
    output: {
      from,
      to: toInclusive,
      kind: kindFilter,
      filters: {
        ...(category ? { category } : {}),
        ...(merchantContains ? { merchant_contains: merchantContains } : {}),
      },
      ...currentSummary,
      comparison,
      sample_transactions: currentRows.slice(0, 15).map((t) => ({
        id: t.id,
        date: t.date,
        merchant: t.merchant,
        amount: Number(t.amount),
        category: t.category,
      })),
      truncated: (currRes.data?.length ?? 0) >= MAX_BREAKDOWN_ROWS,
    },
  };
}

export async function analyzeFinancesFromChat(
  supabase: any,
  chatData: any,
  args: Record<string, any>,
  now: Date = new Date()
): Promise<{ ok: boolean; output?: any; reply?: string }> {
  const currentMonth = karachiMonthStart(now);
  const prevMonth = addMonths(currentMonth, -1);
  const today = karachiToday(now);
  const horizonMonths =
    args.horizon_months !== undefined && args.horizon_months !== null
      ? Math.min(36, Math.max(3, Number(args.horizon_months) || 12))
      : 12;

  const hasPlanPreload =
    Array.isArray(chatData?.assumptions) &&
    Array.isArray(chatData?.buckets) &&
    Array.isArray(chatData?.goalRows);

  const preloadedPlan = hasPlanPreload
    ? {
        assumptions: chatData.assumptions,
        escalationRules: chatData.escalationRules ?? [],
        adjustments: chatData.adjustments ?? [],
        buckets: chatData.buckets,
        goals: chatData.goalRows,
      }
    : undefined;

  const hasCurrMonthTx =
    Array.isArray(chatData?.monthTransactions) && chatData.monthTransactions.length > 0;

  const [inputs, currTx, prevTx, legacyBudgets] = await Promise.all([
    loadProjectionInputs(supabase, now, preloadedPlan),
    hasCurrMonthTx
      ? Promise.resolve(chatData.monthTransactions)
      : fetchTransactionsBetween(supabase, currentMonth, addMonths(currentMonth, 1)),
    fetchTransactionsBetween(supabase, prevMonth, currentMonth),
    Array.isArray(chatData?.budgets)
      ? Promise.resolve(chatData.budgets)
      : supabase.from("budgets").select("category, monthly_limit").then((r: any) => r.data ?? []),
  ]);

  const projectionResult = buildProjection(
    inputs,
    { months: Math.max(horizonMonths, 12), startMonth: SIM_DEFAULT_START },
    now
  );

  const effBudgets = await effectiveBudgets(supabase, currentMonth, now, {
    legacy: legacyBudgets,
    projections: projectionResult.projections,
  });

  const actuals = computeActualVsBudget({
    budgets: effBudgets,
    transactions: currTx,
    month: currentMonth,
    today,
  });

  const currOwnExpenses = currTx.filter(isOwnExpense);
  const prevOwnExpenses = prevTx.filter(isOwnExpense);
  const currSpendSummary = summarizeRows(currOwnExpenses, 5);
  const prevSpendSummary = summarizeRows(prevOwnExpenses, 5);

  const prevCatMap = new Map(
    prevSpendSummary.by_category.map((c) => [normalizeCategory(c.category), c.amount])
  );
  const categoryDeltas = currSpendSummary.by_category
    .map((c) => {
      const prevAmt = prevCatMap.get(normalizeCategory(c.category)) ?? 0;
      return {
        category: c.category,
        current_month: c.amount,
        previous_month: prevAmt,
        change_amount: round25(c.amount - prevAmt),
      };
    })
    .sort((a, b) => b.change_amount - a.change_amount);

  const futureMonths = projectionResult.projections
    .filter((p: any) => monthKey(p.month) >= monthKey(currentMonth))
    .slice(0, horizonMonths);

  const lowestCash = futureMonths.reduce(
    (min: any, p: any) => (!min || p.cash_balance < min.cash_balance ? p : min),
    null
  );
  const firstNegative = futureMonths.find((p: any) => p.cash_balance < 0) ?? null;
  const avgMonthlyNet =
    futureMonths.length > 0
      ? round25(futureMonths.reduce((s: number, p: any) => s + Number(p.net ?? 0), 0) / futureMonths.length)
      : 0;

  // Identify fund shortfalls across the horizon
  const fundIssues: Array<{ fund: string; first_shortfall_month: string; total_shortfall: number }> = [];
  for (const f of projectionResult.funds ?? []) {
    const horizonFund = (f.months ?? []).filter((m: any) => monthKey(m.month) >= monthKey(currentMonth)).slice(0, horizonMonths);
    const totalShortfall = round25(horizonFund.reduce((s: number, m: any) => s + Number(m.shortfall ?? 0), 0));
    const firstShort = horizonFund.find((m: any) => Number(m.shortfall ?? 0) > 0);
    if (totalShortfall > 0 && firstShort) {
      fundIssues.push({
        fund: f.name,
        first_shortfall_month: firstShort.month.slice(0, 7),
        total_shortfall: totalShortfall,
      });
    }
  }

  const goalsAtRisk = (inputs.goalSummaries ?? [])
    .filter((g: any) => g.status === "behind" || g.status === "overdue")
    .map((g: any) => ({
      name: g.name,
      status: g.status,
      target_date: g.target_date,
      shortfall: round25(Number(g.shortfall ?? 0)),
      required_monthly: round25(Number(g.required_monthly ?? 0)),
      planned_monthly: round25(Number(g.planned_monthly ?? 0)),
      extra_monthly_needed: round25(Math.max(0, Number(g.required_monthly ?? 0) - Number(g.planned_monthly ?? 0))),
    }));

  // Deterministic recommendations strictly computed from the figures above
  const recommendations: Array<{
    area: "budget" | "spending" | "fund" | "goal" | "cash_flow";
    priority: "high" | "medium" | "low";
    summary: string;
    suggested_action: string;
  }> = [];

  if (firstNegative) {
    recommendations.push({
      area: "cash_flow",
      priority: "high",
      summary: `Projected cash drops negative in ${firstNegative.month.slice(0, 7)} (PKR ${Math.round(firstNegative.cash_balance)}) with a lowest point of PKR ${Math.round(lowestCash?.cash_balance ?? firstNegative.cash_balance)} in ${lowestCash?.month.slice(0, 7)}.`,
      suggested_action: "Reduce discretionary budgets/planned costs or pause/defer a non-essential plan item before that month.",
    });
  }

  for (const f of fundIssues) {
    recommendations.push({
      area: "fund",
      priority: "high",
      summary: `Fund "${f.fund}" falls short starting ${f.first_shortfall_month} (total shortfall PKR ${Math.round(f.total_shortfall)}).`,
      suggested_action: `Run sum_plan(paid_from_fund="${f.fund}") or increase monthly deposits into "${f.fund}".`,
    });
  }

  for (const b of actuals.budgets.filter((x: any) => x.status === "over" || x.pace?.pace_status === "projected_over")) {
    const projected = b.pace?.projected_month_end ?? b.spent;
    const overage = round25(Math.max(0, projected - b.limit));
    recommendations.push({
      area: "budget",
      priority: b.status === "over" ? "high" : "medium",
      summary: `${b.category} is ${b.status === "over" ? "already over" : "on pace to exceed"} its PKR ${Math.round(b.limit)} budget (spent PKR ${Math.round(b.spent)}, projected PKR ${Math.round(projected)}).`,
      suggested_action: `Cut ${b.category} spending by ~PKR ${Math.round(overage)} this month or adjust its linked budget item.`,
    });
  }

  for (const u of actuals.unbudgeted.slice(0, 3)) {
    if (u.amount <= 0) continue;
    recommendations.push({
      area: "spending",
      priority: "low",
      summary: `Unbudgeted spend in "${u.category}": PKR ${Math.round(u.amount)} across ${u.count} transaction(s) this month.`,
      suggested_action: `Consider setting a monthly budget for "${u.category}" if this is recurring.`,
    });
  }

  for (const g of goalsAtRisk) {
    recommendations.push({
      area: "goal",
      priority: g.status === "overdue" ? "high" : "medium",
      summary: `Goal "${g.name}" (${g.status}) has a shortfall of PKR ${Math.round(g.shortfall)}${g.target_date ? ` by ${g.target_date}` : ""}.`,
      suggested_action:
        g.extra_monthly_needed > 0
          ? `Increase monthly savings toward "${g.name}" by PKR ${Math.round(g.extra_monthly_needed)}/month (to PKR ${Math.round(g.required_monthly)}/month).`
          : `Review target date or linked fund contributions for "${g.name}".`,
    });
  }

  return {
    ok: true,
    output: {
      as_of: today,
      current_month: currentMonth.slice(0, 7),
      previous_month: prevMonth.slice(0, 7),
      horizon_months: horizonMonths,
      spending_comparison: {
        current_total: currSpendSummary.total_amount,
        previous_total: prevSpendSummary.total_amount,
        change_amount: round25(currSpendSummary.total_amount - prevSpendSummary.total_amount),
        change_pct:
          prevSpendSummary.total_amount > 0
            ? round1(((currSpendSummary.total_amount - prevSpendSummary.total_amount) / prevSpendSummary.total_amount) * 100)
            : null,
        biggest_increases: categoryDeltas.filter((d) => d.change_amount > 0).slice(0, 5),
        top_merchants_this_month: currSpendSummary.top_merchants,
      },
      budget_health: {
        over_or_at_risk: actuals.budgets
          .filter((b: any) => b.status !== "ok" || b.pace?.pace_status === "projected_over")
          .map((b: any) => ({
            category: b.category,
            spent: b.spent,
            limit: b.limit,
            pct: b.pct,
            status: b.status,
            projected_month_end: b.pace?.projected_month_end ?? null,
          })),
        unbudgeted: actuals.unbudgeted.slice(0, 6),
        uncategorized_count: actuals.uncategorized_count,
      },
      cash_flow_health: {
        starting_cash_balance: projectionResult.starting_cash_balance,
        avg_monthly_net: avgMonthlyNet,
        first_negative_month: firstNegative ? { month: firstNegative.month.slice(0, 7), cash_balance: round25(firstNegative.cash_balance) } : null,
        lowest_balance: lowestCash ? { month: lowestCash.month.slice(0, 7), cash_balance: round25(lowestCash.cash_balance) } : null,
        fund_shortfalls: fundIssues,
      },
      goals_at_risk: goalsAtRisk,
      recommendations,
    },
  };
}
