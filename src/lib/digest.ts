import { normalizeCategory } from "./actuals";
import { alertContextFromData, evaluateAlerts, listAlerts, syncAlerts } from "./alerts";
import { formatMonthLabel, formatPKR, round1, round25 } from "./format";
import { DIGEST_PERIOD_DAYS, DIGEST_PROJECTION_MONTHS, DIGEST_TOP_MERCHANTS, UPCOMING_ONEOFF_DAYS } from "./insightsConfig";
import { loadInsightsData } from "./insightsData";
import { isOwnExpense, isOwnIncome } from "./kinds";
import { addDays, monthKey } from "./months";

function groupBy(transactions2, nameOf) {
  const groups = new Map();
  for (const t of transactions2) {
    const { key, display } = nameOf(t);
    const g = groups.get(key) ?? { name: display, amount: 0, count: 0 };
    g.amount += Number(t.amount);
    g.count += 1;
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, amount: round25(g.amount) })).sort((a, b) => b.amount - a.amount);
}
var sumAmount = (txs) => round25(txs.reduce((s, t) => s + Number(t.amount), 0));
function buildDigest(ctx) {
  const periodEnd = addDays(ctx.today, -1);
  const periodStart = addDays(periodEnd, -(DIGEST_PERIOD_DAYS - 1));
  const prevEnd = addDays(periodStart, -1);
  const prevStart = addDays(prevEnd, -(DIGEST_PERIOD_DAYS - 1));
  const inRange = (t, from, to) => t.date >= from && t.date <= to;
  const inPeriod = (t) => inRange(t, periodStart, periodEnd);
  const inPrevious = (t) => inRange(t, prevStart, prevEnd);
  const current = ctx.transactions.filter((t) => isOwnExpense(t) && inPeriod(t));
  const previous = ctx.transactions.filter((t) => isOwnExpense(t) && inPrevious(t));
  const incomeNow = ctx.transactions.filter((t) => isOwnIncome(t) && inPeriod(t));
  const incomePrev = ctx.transactions.filter((t) => isOwnIncome(t) && inPrevious(t));
  const total = sumAmount(current);
  const previousTotal = sumAmount(previous);
  const byCategory = groupBy(current, (t) => ({
    key: normalizeCategory(t.category) || "uncategorized",
    display: (t.category ?? "").trim() || "Uncategorized"
  })).map((g) => ({ category: g.name, amount: g.amount, count: g.count }));
  const incomeByCategory = groupBy(incomeNow, (t) => ({
    key: normalizeCategory(t.category) || "other income",
    display: (t.category ?? "").trim() || "Other income"
  })).map((g) => ({ category: g.name, amount: g.amount, count: g.count }));
  const topMerchants = groupBy(current, (t) => {
    const display = (t.merchant ?? "").trim() || "Unknown";
    return { key: display.toLowerCase(), display };
  }).slice(0, DIGEST_TOP_MERCHANTS).map((g) => ({ merchant: g.name, amount: g.amount, count: g.count }));
  const horizon = ctx.projections.filter((p) => monthKey(p.month) >= monthKey(ctx.actuals.month));
  const nextMonths = horizon.slice(0, DIGEST_PROJECTION_MONTHS).map((p) => ({
    month: p.month,
    net: p.net,
    ending_balance: p.cash_balance
  }));
  const lowest = horizon.length > 0 ? horizon.reduce((min, p) => p.cash_balance < min.cash_balance ? p : min) : null;
  const windowEnd = addDays(ctx.today, UPCOMING_ONEOFF_DAYS);
  const upcoming = [];
  for (const a of ctx.oneOffAssumptions) {
    if (!a.start_month) continue;
    if (monthKey(a.start_month) < monthKey(ctx.today) || a.start_month > windowEnd) continue;
    const month = ctx.projections.find((p) => monthKey(p.month) === monthKey(a.start_month));
    const item = month?.line_items.find((li) => li.key === a.key && li.type === "cost");
    const planned = item ? item.final_value + (item.fund_paid ?? 0) : 0;
    if (item && planned > 0) {
      upcoming.push({ key: a.key, label: a.label, month: month.month, amount: planned });
    }
  }
  upcoming.sort((a, b) => a.month < b.month ? -1 : a.month > b.month ? 1 : b.amount - a.amount);
  const payload = {
    period_start: periodStart,
    period_end: periodEnd,
    generated_for: ctx.today,
    spend: {
      total,
      transaction_count: current.length,
      previous_total: previousTotal,
      change_amount: round25(total - previousTotal),
      change_pct: previousTotal > 0 ? round1((total - previousTotal) / previousTotal * 100) : null,
      by_category: byCategory,
      top_merchants: topMerchants
    },
    income: {
      total: sumAmount(incomeNow),
      transaction_count: incomeNow.length,
      previous_total: sumAmount(incomePrev),
      by_category: incomeByCategory
    },
    month_to_date: ctx.actuals,
    goals: ctx.goals.map((g) => ({
      name: g.name,
      status: g.status,
      progress_pct: g.progress_pct,
      required_monthly: g.required_monthly,
      planned_monthly: g.planned_monthly,
      target_date: g.target_date,
      shortfall: g.shortfall
    })),
    projection: {
      next_months: nextMonths,
      lowest_balance: lowest ? { month: lowest.month, cash_balance: lowest.cash_balance } : null
    },
    upcoming_one_offs: upcoming,
    alerts: ctx.alerts
  };
  return { period_start: periodStart, period_end: periodEnd, payload, summary_text: buildSummaryText(payload) };
}
function buildSummaryText(p) {
  const lines = [];
  lines.push(`Weekly digest: ${p.period_start} to ${p.period_end}`);
  lines.push("");
  const s = p.spend;
  let spendLine = `Spending: ${formatPKR(s.total)} across ${s.transaction_count} transaction${s.transaction_count === 1 ? "" : "s"}`;
  if (s.change_pct !== null) {
    const dir = s.change_amount > 0 ? "up" : s.change_amount < 0 ? "down" : "flat";
    spendLine += dir === "flat" ? " (flat vs the prior 7 days)" : ` (${dir} ${Math.abs(s.change_pct)}% vs the prior 7 days, ${formatPKR(s.previous_total)})`;
  } else if (s.previous_total === 0) {
    spendLine += " (nothing logged in the prior 7 days)";
  }
  lines.push(spendLine + ".");
  if (s.by_category.length > 0) {
    lines.push(`By category: ${s.by_category.map((c) => `${c.category} ${formatPKR(c.amount)}`).join(", ")}.`);
  }
  if (s.top_merchants.length > 0) {
    lines.push(`Top merchants: ${s.top_merchants.map((m) => `${m.merchant} ${formatPKR(m.amount)}`).join(", ")}.`);
  }
  lines.push(
    p.income.transaction_count > 0 ? `Income: ${formatPKR(p.income.total)} across ${p.income.transaction_count} transaction${p.income.transaction_count === 1 ? "" : "s"}${p.income.by_category.length > 0 ? ` (${p.income.by_category.map((c) => `${c.category} ${formatPKR(c.amount)}`).join(", ")})` : ""}.` : "Income: none logged this week."
  );
  lines.push("");
  const tracked = p.month_to_date.budgets.filter((b) => b.tracked);
  lines.push(`Month to date (${formatMonthLabel(p.month_to_date.month)}), budgets with logged spending:`);
  if (tracked.length === 0) {
    lines.push("- No logged transactions match a budget category yet.");
  } else {
    for (const b of tracked) {
      const pace = b.pace?.pace_status === "projected_over" ? ", on pace to exceed" : "";
      lines.push(`- ${b.category}: ${formatPKR(b.spent)} of ${formatPKR(b.limit)} (${b.pct}%, ${b.status}${pace})`);
    }
  }
  lines.push("");
  lines.push("Goals:");
  if (p.goals.length === 0) {
    lines.push("- No goals set.");
  } else {
    for (const g of p.goals) {
      lines.push(
        `- ${g.name}: ${g.status.replace("_", " ")}, ${g.progress_pct}% funded, needs ${formatPKR(g.required_monthly)}/mo vs planned ${formatPKR(g.planned_monthly)}/mo`
      );
    }
  }
  lines.push("");
  lines.push("Projection:");
  for (const m of p.projection.next_months) {
    lines.push(`- ${formatMonthLabel(m.month)}: net ${formatPKR(m.net)}, ending balance ${formatPKR(m.ending_balance)}`);
  }
  if (p.projection.lowest_balance) {
    lines.push(`Lowest projected balance in the next 12 months: ${formatPKR(p.projection.lowest_balance.cash_balance)} in ${formatMonthLabel(p.projection.lowest_balance.month)}.`);
  }
  lines.push("");
  lines.push(`Upcoming one-off costs (next ${UPCOMING_ONEOFF_DAYS} days):`);
  if (p.upcoming_one_offs.length === 0) {
    lines.push("- None.");
  } else {
    for (const o of p.upcoming_one_offs) lines.push(`- ${o.label}: ${formatPKR(o.amount)} in ${formatMonthLabel(o.month)}`);
  }
  lines.push("");
  lines.push("Active alerts:");
  if (p.alerts.length === 0) {
    lines.push("- Nothing needs attention.");
  } else {
    for (const a of p.alerts) lines.push(`- [${a.severity}] ${a.title}`);
  }
  return lines.join("\n");
}
export async function generateAndStoreDigest(supabase, now = new Date(), userId) {
  const data = await loadInsightsData(supabase, now);
  const alertCtx = alertContextFromData(data);
  await syncAlerts(supabase, evaluateAlerts(alertCtx), now, userId);
  const active = await listAlerts(supabase);
  const digest = buildDigest({
    today: data.today,
    transactions: data.recentTransactions,
    actuals: alertCtx.actuals,
    goals: data.goals,
    projections: data.projections,
    oneOffAssumptions: data.oneOffAssumptions,
    alerts: active.map((a) => ({ dedupe_key: a.dedupe_key, type: a.type, severity: a.severity, title: a.title, detail: a.detail }))
  });
  const { data: row, error } = await supabase.from("digests").upsert(
    {
      period_start: digest.period_start,
      period_end: digest.period_end,
      payload: digest.payload,
      summary_text: digest.summary_text,
      ...userId ? { user_id: userId } : {}
    },
    { onConflict: "user_id,period_end" }
  ).select().single();
  if (error) throw new Error(`Failed to store digest: ${error.message}`);
  return row;
}
