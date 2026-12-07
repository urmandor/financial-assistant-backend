import { listGoals } from "./goals";
import { addMonths, currentMonthStart, monthKey, parseMonth } from "./months";
import { effectiveRepeat, repeatHitsMonth } from "./repeat";

function isAfter(a, b) {
  return monthKey(a) > monthKey(b);
}
function isBeforeOrEqual(a, b) {
  return monthKey(a) <= monthKey(b);
}
var PLAN_BASELINE_MONTH = "2026-07-01";
function countTriggers(currentMonth, triggerMonth, anchor, inclusive) {
  const { year: curYear, month: curMonth } = parseMonth(currentMonth);
  const { year: startYear, month: startMonth } = parseMonth(anchor);
  const sameYearOk = inclusive ? startMonth <= triggerMonth : startMonth < triggerMonth;
  const firstOccurrenceYear = sameYearOk ? startYear : startYear + 1;
  if (curYear < firstOccurrenceYear) return 0;
  if (curYear === firstOccurrenceYear) return curMonth >= triggerMonth ? 1 : 0;
  let count = curYear - firstOccurrenceYear;
  if (curMonth >= triggerMonth) count += 1;
  return count;
}
var r2 = (n) => Math.round(n * 100) / 100;
export function projectMonths(assumptions2, escalationRules, adjustments, opts, goals2 = []) {
  const asOfMonth = opts.asOfMonth ?? opts.startMonth;
  const fundedByGoal = new Map();
  const contributeToGoal = (goal, month) => {
    if (goal.monthly_contribution <= 0 || goal.remaining_amount <= 0) return 0;
    if (monthKey(month) < monthKey(asOfMonth)) return 0;
    if (goal.target_date && monthKey(month) > monthKey(goal.target_date)) return 0;
    const funded = fundedByGoal.get(goal.name) ?? 0;
    const amount = Math.min(goal.monthly_contribution, goal.remaining_amount - funded);
    if (amount <= 0) return 0;
    fundedByGoal.set(goal.name, funded + amount);
    return amount;
  };
  const skippedAssumptionKeys = new Set(
    goals2.filter((g) => g.funds_assumption_key && g.monthly_contribution > 0).map((g) => g.funds_assumption_key)
  );
  for (let k = 0; monthKey(addMonths(asOfMonth, k)) < monthKey(opts.startMonth); k++) {
    for (const goal of goals2) contributeToGoal(goal, addMonths(asOfMonth, k));
  }
  const funds = (opts.funds ?? []).map((f) => ({
    name: f.name,
    norm: f.name.trim().toLowerCase(),
    balance: f.opening_balance
  }));
  const intoByKey = new Map(
    assumptions2.filter((a) => a.into_bucket && a.into_bucket.trim()).map((a) => [a.key, a.into_bucket.trim().toLowerCase()])
  );
  const paidFromByKey = new Map(
    assumptions2.filter((a) => a.paid_from_bucket && a.paid_from_bucket.trim()).map((a) => [a.key, a.paid_from_bucket.trim().toLowerCase()])
  );
  const hiddenMonths = funds.length > 0 ? Math.max(0, monthKey(opts.startMonth) - monthKey(asOfMonth)) : 0;
  const rulesByKey = new Map();
  for (const rule of escalationRules) {
    const list = rulesByKey.get(rule.assumption_key) ?? [];
    list.push(rule);
    rulesByKey.set(rule.assumption_key, list);
  }
  const adjustmentsByKey = new Map();
  for (const adj of adjustments) {
    const list = adjustmentsByKey.get(adj.assumption_key) ?? [];
    list.push(adj);
    adjustmentsByKey.set(adj.assumption_key, list);
  }
  const results = [];
  let previousBalance = opts.startingCashBalance;
  for (let i = -hiddenMonths; i < opts.numMonths; i++) {
    const currentMonth = addMonths(opts.startMonth, i);
    let income = 0;
    let costs = 0;
    const lineItems = [];
    for (const assumption of assumptions2) {
      if (assumption.assumption_type === "reference") {
        continue;
      }
      if (skippedAssumptionKeys.has(assumption.key)) {
        continue;
      }
      if (assumption.is_recurring) {
        if (!repeatHitsMonth(effectiveRepeat(assumption), assumption.start_month, currentMonth)) {
          continue;
        }
        if (assumption.start_month && isAfter(assumption.start_month, currentMonth)) {
          continue;
        }
        if (assumption.end_month && isAfter(currentMonth, assumption.end_month)) {
          continue;
        }
      } else {
        if (!assumption.start_month || monthKey(assumption.start_month) !== monthKey(currentMonth)) {
          continue;
        }
      }
      const baseValue = assumption.value;
      let escalatedValue = baseValue;
      const rules2 = rulesByKey.get(assumption.key) ?? [];
      for (const rule of rules2) {
        const timesTriggered = rule.start_month ? countTriggers(currentMonth, rule.trigger_month, rule.start_month, true) : countTriggers(currentMonth, rule.trigger_month, assumption.start_month ?? PLAN_BASELINE_MONTH, false);
        if (timesTriggered > 0) {
          escalatedValue = Math.round(baseValue * Math.pow(1 + rule.escalation_pct, timesTriggered));
        }
      }
      let finalValue = escalatedValue;
      let adjustmentApplied = null;
      const activeAdjustments = (adjustmentsByKey.get(assumption.key) ?? []).filter(
        (adj) => isBeforeOrEqual(adj.start_month, currentMonth) && isBeforeOrEqual(currentMonth, adj.end_month)
      );
      for (const adj of activeAdjustments) {
        if (adj.mode === "override") {
          finalValue = adj.value ?? escalatedValue;
        } else if (adj.mode === "pause") {
          finalValue = 0;
        } else if (adj.mode === "delta") {
          finalValue = escalatedValue + (adj.value ?? 0);
        }
        adjustmentApplied = adj.mode;
      }
      const lineType = assumption.assumption_type === "income" ? "income" : "cost";
      if (lineType === "income") {
        income += finalValue;
      } else {
        costs += finalValue;
      }
      lineItems.push({
        key: assumption.key,
        label: assumption.label,
        type: lineType,
        category: assumption.category ?? "",
        spend_categories: lineType === "cost" ? assumption.spend_categories ?? [] : [],
        base_value: baseValue,
        escalated_value: escalatedValue,
        adjustment_applied: adjustmentApplied,
        final_value: finalValue,
        fund_paid: 0,
        into_bucket: lineType === "cost" ? assumption.into_bucket ?? null : null
      });
    }
    const fundMonths = [];
    for (const fund of funds) {
      let saved = 0;
      let paid = 0;
      let shortfall = 0;
      const shortfalls = [];
      if (monthKey(currentMonth) >= monthKey(asOfMonth)) {
        for (const li of lineItems) {
          if (li.type === "cost" && intoByKey.get(li.key) === fund.norm) saved += li.final_value;
        }
        fund.balance += saved;
        for (const li of lineItems) {
          if (li.type !== "cost" || li.final_value <= 0 || intoByKey.has(li.key)) continue;
          if ((paidFromByKey.get(li.key) ?? "") !== fund.norm) continue;
          const pay = Math.min(li.final_value, Math.max(0, fund.balance));
          const short = li.final_value - pay;
          if (pay > 0) {
            fund.balance -= pay;
            li.final_value -= pay;
            li.fund_paid += pay;
            li.adjustment_applied = `paid from ${fund.name}`;
            costs -= pay;
            paid += pay;
          }
          if (short > 5e-3) {
            shortfall += short;
            shortfalls.push({ key: li.key, label: li.label, short_by: Math.round(short * 100) / 100 });
          }
        }
      }
      fundMonths.push({
        name: fund.name,
        balance: Math.round(fund.balance * 100) / 100,
        saved: Math.round(saved * 100) / 100,
        paid: Math.round(paid * 100) / 100,
        shortfall: Math.round(shortfall * 100) / 100,
        shortfalls
      });
    }
    if (i < 0) continue;
    for (const goal of goals2) {
      const amount = contributeToGoal(goal, currentMonth);
      if (amount <= 0) continue;
      costs += amount;
      lineItems.push({
        key: `goal:${goal.name}`,
        label: `Goal: ${goal.name}`,
        type: "cost",
        category: "",
        spend_categories: [],
        base_value: amount,
        escalated_value: amount,
        adjustment_applied: null,
        final_value: amount,
        fund_paid: 0,
        into_bucket: null
      });
    }
    const net = income - costs;
    const cashBalance = previousBalance + net;
    results.push({
      month: currentMonth,
      income: Math.round(income * 100) / 100,
      costs: Math.round(costs * 100) / 100,
      net: Math.round(net * 100) / 100,
      cash_balance: Math.round(cashBalance * 100) / 100,
      line_items: lineItems,
      funds: fundMonths,
      fund_savings: r2(lineItems.reduce((s, li) => s + (li.type === "cost" && li.into_bucket ? li.final_value : 0), 0)),
      spending: r2(lineItems.reduce((s, li) => s + (li.type === "cost" && !li.into_bucket ? li.final_value + li.fund_paid : 0), 0)),
      fund_saved: r2(lineItems.reduce((s, li) => s + (li.type === "cost" && li.into_bucket ? li.final_value : 0), 0)),
      fund_paid: r2(lineItems.reduce((s, li) => s + (li.type === "cost" ? li.fund_paid : 0), 0)),
      funds_net: r2(
        lineItems.reduce((s, li) => s + (li.type === "cost" ? (li.into_bucket ? li.final_value : 0) - li.fund_paid : 0), 0)
      ),
      funds_total: r2(fundMonths.reduce((s, f) => s + f.balance, 0))
    });
    previousBalance = cashBalance;
  }
  return results;
}
export async function runFundForecast(supabase, now, months, alsoBuckets = [], pre) {
  const out = new Map();
  const [assumptions2, rules2, adjustments, bucketsRes] = pre ? [
    { data: pre.assumptions, error: null },
    { data: pre.escalationRules, error: null },
    { data: pre.adjustments, error: null },
    { data: pre.buckets, error: null }
  ] : await Promise.all([
    supabase.from("assumptions").select("*"),
    supabase.from("escalation_rules").select("*"),
    supabase.from("adjustments").select("*"),
    supabase.from("buckets").select("*")
  ]);
  if (assumptions2.error || rules2.error || adjustments.error || bucketsRes.error) return out;
  const rows2 = assumptions2.data ?? [];
  const touched = new Set();
  for (const a of rows2) {
    for (const n of [a.paid_from_bucket, a.into_bucket]) if (n && n.trim()) touched.add(n.trim().toLowerCase());
  }
  for (const n of alsoBuckets) touched.add(n.trim().toLowerCase());
  const funds = (bucketsRes.data ?? []).map((b) => ({ name: b.name, opening_balance: Number(b.current_balance ?? 0) })).filter((f) => touched.has(f.name.trim().toLowerCase()));
  if (funds.length === 0) return out;
  const startMonth = currentMonthStart(now);
  const projections2 = projectMonths(
    rows2,
    rules2.data ?? [],
    adjustments.data ?? [],
    { startMonth, numMonths: months, startingCashBalance: 0, asOfMonth: startMonth, funds }
  );
  for (const s of summarizeFunds(funds, projections2)) {
    out.set(s.name.trim().toLowerCase(), [s.opening_balance, ...s.months.map((m) => m.balance)]);
  }
  return out;
}
function summarizeFunds(funds, projections2) {
  return funds.map((f) => {
    const months = projections2.map((p) => {
      const m = p.funds.find((x) => x.name === f.name);
      return { month: p.month, balance: m?.balance ?? f.opening_balance, saved: m?.saved ?? 0, paid: m?.paid ?? 0, shortfall: m?.shortfall ?? 0 };
    });
    const firstProj = projections2.find((p) => (p.funds.find((x) => x.name === f.name)?.shortfall ?? 0) > 0);
    const fm = firstProj?.funds.find((x) => x.name === f.name);
    return {
      name: f.name,
      opening_balance: f.opening_balance,
      months,
      first_shortfall: firstProj && fm ? { month: firstProj.month, short_by: fm.shortfall, items: fm.shortfalls } : null
    };
  });
}
export async function loadProjectionInputs(supabase, now = new Date(), pre) {
  const [{ data: assumptions2 }, { data: escalationRules }, { data: adjustments }, { data: goals2 }, bucketsRes] = pre ? [
    { data: pre.assumptions },
    { data: pre.escalationRules },
    { data: pre.adjustments },
    await listGoals(supabase, now, pre),
    { data: pre.buckets }
  ] : await Promise.all([
    supabase.from("assumptions").select("*"),
    supabase.from("escalation_rules").select("*"),
    supabase.from("adjustments").select("*"),
    listGoals(supabase, now),
    supabase.from("buckets").select("*")
  ]);
  return {
    assumptions: assumptions2 ?? [],
    escalationRules: escalationRules ?? [],
    adjustments: adjustments ?? [],
    goals: (goals2 ?? []).map((g) => g.contribution_item ? { ...g, monthly_contribution: 0, contribution_via_plan: true } : g),
    buckets: bucketsRes.data ?? [],
    goalSummaries: goals2 ?? []
  };
}
export function buildProjection(inputs, opts, now = new Date()) {
  const { assumptions: assumptions2, escalationRules, adjustments, goals: goals2, buckets: buckets2 } = inputs;
  const payers = new Set(assumptions2.map((a) => String(a.paid_from_bucket ?? "").trim().toLowerCase()).filter(Boolean));
  const savers = new Set(assumptions2.map((a) => String(a.into_bucket ?? "").trim().toLowerCase()).filter(Boolean));
  const funds = buckets2.map((b) => ({ name: b.name, opening_balance: Number(b.current_balance ?? 0) })).filter((f) => savers.has(f.name.trim().toLowerCase()) || payers.has(f.name.trim().toLowerCase()));
  const cashOnHand = assumptions2.find((a) => a.key === "cash_on_hand");
  const startingCashBalance = cashOnHand ? Number(cashOnHand.value) : 0;
  const projections2 = projectMonths(
    assumptions2,
    escalationRules,
    adjustments,
    { startMonth: opts.startMonth, numMonths: opts.months, startingCashBalance, asOfMonth: currentMonthStart(now), funds },
    goals2
  );
  return {
    projections: projections2,
    funds: summarizeFunds(funds, projections2),
    starting_cash_balance: startingCashBalance,
    start_month: opts.startMonth,
    months: opts.months
  };
}
export async function runProjection(supabase, opts, transform?: (inputs: any) => any) {
  const now = new Date();
  const loaded = await loadProjectionInputs(supabase, now);
  return buildProjection(transform ? transform(loaded) : loaded, opts, now);
}
