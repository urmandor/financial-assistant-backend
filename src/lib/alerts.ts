import { computeActualVsBudget, plannedCostsFor } from "./actuals";
import { formatMonthLabel, formatPKR } from "./format";
import { GOAL_DEADLINE_WINDOW_DAYS, NEGATIVE_BALANCE_HORIZON_MONTHS, STALE_DAYS } from "./insightsConfig";
import { daysBetween, monthKey } from "./months";

var SEVERITY_RANK = { critical: 0, warning: 1, info: 2 };
export function evaluateAlerts(ctx) {
  const alerts2 = [];
  const ym = ctx.month.slice(0, 7);
  for (const b of ctx.actuals.budgets) {
    const key = `${b.category}:${ym}`;
    if (b.status === "over") {
      alerts2.push({
        dedupe_key: `budget_over:${key}`,
        type: "budget_over",
        severity: "critical",
        title: `${b.category} is over budget`,
        detail: `${formatPKR(b.spent)} spent of ${formatPKR(b.limit)} (${b.pct}%) this month.`
      });
    } else if (b.status === "warning") {
      alerts2.push({
        dedupe_key: `budget_near:${key}`,
        type: "budget_near",
        severity: "warning",
        title: `${b.category} is near its limit`,
        detail: `${formatPKR(b.spent)} spent of ${formatPKR(b.limit)} (${b.pct}%) this month.`
      });
    }
    if (b.status !== "over" && b.pace?.pace_status === "projected_over" && b.pace.projected_month_end !== null) {
      alerts2.push({
        dedupe_key: `budget_pace:${key}`,
        type: "budget_pace",
        severity: "warning",
        title: `${b.category} is on pace to exceed its budget`,
        detail: `At the current rate ${b.category} will reach about ${formatPKR(b.pace.projected_month_end)} by month end, against a limit of ${formatPKR(b.limit)}.`
      });
    }
  }
  for (const g of ctx.goals) {
    if (g.status === "overdue") {
      alerts2.push({
        dedupe_key: `goal_overdue:${g.name}`,
        type: "goal_overdue",
        severity: "critical",
        title: `Goal "${g.name}" is overdue`,
        detail: `The target date${g.target_date ? ` (${g.target_date})` : ""} has passed and the goal is not fully funded.`
      });
    } else if (g.status === "behind") {
      const daysLeft = g.target_date ? daysBetween(ctx.today, g.target_date) : null;
      const urgent = daysLeft !== null && daysLeft <= GOAL_DEADLINE_WINDOW_DAYS;
      alerts2.push({
        dedupe_key: `goal_behind:${g.name}`,
        type: "goal_behind",
        severity: urgent ? "critical" : "warning",
        title: `Goal "${g.name}" is behind schedule`,
        detail: `Projected shortfall of ${formatPKR(g.shortfall)} at the deadline${g.target_date ? ` (${g.target_date})` : ""}${urgent ? `, which is within ${GOAL_DEADLINE_WINDOW_DAYS} days` : ""}.`
      });
    }
  }
  const horizon = ctx.projections.filter((p) => monthKey(p.month) >= monthKey(ctx.month)).slice(0, NEGATIVE_BALANCE_HORIZON_MONTHS);
  const firstNegative = horizon.find((p) => p.cash_balance < 0);
  if (firstNegative) {
    const lowest = horizon.reduce((min, p) => p.cash_balance < min.cash_balance ? p : min);
    alerts2.push({
      dedupe_key: "balance_negative",
      type: "balance_negative",
      severity: "critical",
      title: "Projected cash balance goes negative",
      detail: `The balance first goes negative in ${formatMonthLabel(firstNegative.month)} (${formatPKR(firstNegative.cash_balance)}). The lowest point is ${formatPKR(lowest.cash_balance)} in ${formatMonthLabel(lowest.month)}.`
    });
  }
  const seenFunds = new Set();
  for (const p of horizon) {
    for (const f of p.funds ?? []) {
      if (f.shortfall <= 0 || seenFunds.has(f.name)) continue;
      seenFunds.add(f.name);
      const first = f.shortfalls[0];
      const more = f.shortfalls.length > 1 ? ` (and ${f.shortfalls.length - 1} more that month)` : "";
      alerts2.push({
        dedupe_key: `fund_shortfall:${f.name.trim().toLowerCase()}`,
        type: "fund_shortfall",
        severity: "warning",
        title: `${f.name} can't cover ${first?.label ?? "a planned item"} in ${formatMonthLabel(p.month)} (short by ${formatPKR(first?.short_by ?? f.shortfall)})`,
        detail: `The ${f.name} fund has ${formatPKR(f.balance)} left that month, so ${formatPKR(f.shortfall)} of items paid from it fall back to cash${more}. Add more saving to the fund, move the item, or pay less from it.`
      });
    }
  }
  if (ctx.lastTransactionDate === null) {
    alerts2.push({
      dedupe_key: "stale_data",
      type: "stale_data",
      severity: "info",
      title: "No transactions logged yet",
      detail: "Log your spending so budgets and digests reflect reality."
    });
  } else {
    const idleDays = daysBetween(ctx.lastTransactionDate, ctx.today);
    if (idleDays >= STALE_DAYS) {
      alerts2.push({
        dedupe_key: "stale_data",
        type: "stale_data",
        severity: "info",
        title: "No recent transactions",
        detail: `Nothing has been logged for ${idleDays} days (last on ${ctx.lastTransactionDate}). Budget tracking may be out of date.`
      });
    }
  }
  if (ctx.actuals.uncategorized_count > 0) {
    const n = ctx.actuals.uncategorized_count;
    alerts2.push({
      dedupe_key: `uncategorized:${ym}`,
      type: "uncategorized",
      severity: "info",
      title: `${n} uncategorized transaction${n === 1 ? "" : "s"} this month`,
      detail: "Consider adding a categorization rule for the merchants involved so they are categorized automatically."
    });
  }
  return alerts2;
}
export function alertContextFromData(data) {
  const actuals2 = computeActualVsBudget({
    budgets: data.budgets,
    transactions: data.monthTransactions,
    month: data.month,
    today: data.today,
    plannedCosts: plannedCostsFor(data.projections, data.month)
  });
  return {
    today: data.today,
    month: data.month,
    actuals: actuals2,
    goals: data.goals,
    projections: data.projections,
    lastTransactionDate: data.lastTransactionDate
  };
}
export function sortAlerts(alerts2) {
  return [...alerts2].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (a.last_seen < b.last_seen ? 1 : a.last_seen > b.last_seen ? -1 : 0)
  );
}
export function countAlerts(alerts2) {
  const counts = { critical: 0, warning: 0, info: 0, total: alerts2.length };
  for (const a of alerts2) counts[a.severity]++;
  return counts;
}
async function expectOk(op, what) {
  const { error } = await op;
  if (error) throw new Error(`Failed to ${what}: ${error.message}`);
}
export async function syncAlerts(supabase, evaluated, now = new Date(), userId) {
  const nowIso = now.toISOString();
  const { data: existing, error } = await supabase.from("alerts").select("id, dedupe_key, status");
  if (error) throw new Error(`Failed to read alerts: ${error.message}`);
  const byKey = new Map(
    (existing ?? []).map((r) => [r.dedupe_key, { id: r.id, status: r.status }])
  );
  const firing = new Map(evaluated.map((a) => [a.dedupe_key, a]));
  const result = { inserted: 0, updated: 0, reactivated: 0, resolved: 0 };
  const inserts = [];
  const ops = [];
  for (const alert of firing.values()) {
    const prior = byKey.get(alert.dedupe_key);
    const fields = { type: alert.type, severity: alert.severity, title: alert.title, detail: alert.detail };
    if (!prior) {
      inserts.push({ ...fields, dedupe_key: alert.dedupe_key, status: "active", first_seen: nowIso, last_seen: nowIso, ...userId ? { user_id: userId } : {} });
      result.inserted++;
    } else if (prior.status === "active") {
      ops.push(expectOk(supabase.from("alerts").update({ ...fields, last_seen: nowIso }).eq("id", prior.id), "update alert"));
      result.updated++;
    } else if (prior.status === "dismissed") {
      ops.push(expectOk(supabase.from("alerts").update({ last_seen: nowIso }).eq("id", prior.id), "touch dismissed alert"));
    } else {
      ops.push(
        expectOk(
          supabase.from("alerts").update({ ...fields, status: "active", resolved_at: null, dismissed_at: null, first_seen: nowIso, last_seen: nowIso }).eq("id", prior.id),
          "reactivate alert"
        )
      );
      result.reactivated++;
    }
  }
  for (const [key, prior] of byKey) {
    if (firing.has(key) || prior.status === "resolved") continue;
    ops.push(expectOk(supabase.from("alerts").update({ status: "resolved", resolved_at: nowIso }).eq("id", prior.id), "resolve alert"));
    result.resolved++;
  }
  if (inserts.length > 0) {
    ops.push(expectOk(supabase.from("alerts").upsert(inserts, { onConflict: "dedupe_key", ignoreDuplicates: true }), "insert alerts"));
  }
  await Promise.all(ops);
  return result;
}
export async function listAlerts(supabase, includeDismissed = false) {
  const statuses = includeDismissed ? ["active", "dismissed"] : ["active"];
  const { data, error } = await supabase.from("alerts").select("*").in("status", statuses);
  if (error) throw new Error(`Failed to list alerts: ${error.message}`);
  return sortAlerts(data ?? []);
}
export async function dismissAlert(supabase, id, now = new Date()) {
  const { data, error } = await supabase.from("alerts").update({ status: "dismissed", dismissed_at: now.toISOString() }).eq("id", id).eq("status", "active").select().maybeSingle();
  if (error) throw new Error(`Failed to dismiss alert: ${error.message}`);
  return data ?? null;
}
