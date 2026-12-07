import { monthKey } from "./months";
import { buildProjection } from "./projection";
import { SIM_DEFAULT_START, toMonthStart } from "./simulate";

var norm7 = (v) => (v ?? "").trim().toLowerCase();
var round27 = (n) => Math.round(n * 100) / 100;
var sameName = (item, wanted) => {
  const a = norm7(item);
  const b = norm7(wanted);
  return a !== "" && b !== "" && (a === b || a.includes(b) || b.includes(a));
};
function sizeFund(inputs, result, fundName, lines, from, to) {
  const bucket = inputs.buckets.find((b) => sameName(b.name, fundName));
  if (!bucket) return null;
  const summary = result.funds.find((x) => norm7(x.name) === norm7(bucket.name));
  const rangeMonths = result.projections.map((p) => p.month).filter((m) => monthKey(m) >= monthKey(from) && monthKey(m) <= monthKey(to));
  if (rangeMonths.length === 0) return null;
  const idx = summary ? summary.months.findIndex((m) => m.month === rangeMonths[0]) : -1;
  const opening = summary ? idx > 0 ? summary.months[idx - 1].balance : summary.opening_balance : Number(bucket.current_balance ?? 0);
  const into = (l) => l.type === "cost" && sameName(l.intoFund, bucket.name);
  const outOf = (l) => l.type === "cost" && sameName(l.paidFromFund, bucket.name);
  const deposits = rangeMonths.map((m) => lines.filter((l) => l.month === m && into(l)).reduce((s, l) => s + l.amount, 0));
  const payouts = rangeMonths.map((m) => lines.filter((l) => l.month === m && outOf(l)).reduce((s, l) => s + l.amount, 0));
  const items = new Map();
  for (const l of lines) {
    if (!outOf(l) || l.amount === 0) continue;
    const it = items.get(l.key) ?? { key: l.key, label: l.label, total: 0, months: [] };
    it.total = round27(it.total + l.amount);
    it.months.push({ month: l.month.slice(0, 7), amount: round27(l.amount) });
    items.set(l.key, it);
  }
  let balance = opening;
  let lowest = null;
  const shortfall = [];
  rangeMonths.forEach((m, i) => {
    balance = balance + deposits[i] - payouts[i];
    if (lowest === null || balance < lowest.amount) lowest = { month: m.slice(0, 7), amount: round27(balance) };
    if (balance < 0) shortfall.push({ month: m.slice(0, 7), balance: round27(balance) });
  });
  let cum = 0;
  let needed = 0;
  payouts.forEach((p, i) => {
    cum += p;
    needed = Math.max(needed, (cum - opening) / (i + 1));
  });
  const totalPaid = round27(payouts.reduce((s, x) => s + x, 0));
  const totalDeposited = round27(deposits.reduce((s, x) => s + x, 0));
  const n = rangeMonths.length;
  return {
    fund: bucket.name,
    months_in_range: n,
    opening_balance: round27(opening),
    total_paid_out: totalPaid,
    payouts_by_item: [...items.values()].sort((a, b) => b.total - a.total),
    total_deposited: totalDeposited,
    net_change: round27(totalDeposited - totalPaid),
    balance_at_end: round27(opening + totalDeposited - totalPaid),
    lowest_balance: lowest,
    shortfall_months: shortfall,
    suggested_flat_monthly_deposit: Math.ceil(Math.max(0, needed) - 1e-9) || 0,
    current_average_monthly_deposit: round27(totalDeposited / n),
    average_payout_per_month: round27(totalPaid / n),
    note: "suggested_flat_monthly_deposit replaces the current deposits in every month of the range. This is a calculation only: nothing was changed."
  };
}
export function sumPlan(inputs, q, now = new Date()) {
  const from = toMonthStart(q.from_month);
  const to = toMonthStart(q.to_month);
  const available_funds = inputs.buckets.map((b) => b.name);
  const available_categories = [...new Set(inputs.assumptions.map((a) => a.category).filter((c) => c && norm7(c) !== "general"))];
  if (!from || !to || to < from) return { ok: false, error: "from_month and to_month must be months (YYYY-MM) with to not before from", available_funds, available_categories };
  const start = from < SIM_DEFAULT_START ? from : SIM_DEFAULT_START;
  const wantedMonths = monthKey(to) - monthKey(start) + 1;
  const months = Math.min(60, Math.max(wantedMonths, 6));
  const result = buildProjection(inputs, { months, startMonth: start }, now);
  const lastMonth = result.projections[result.projections.length - 1]?.month ?? to;
  const effectiveTo = monthKey(to) > monthKey(lastMonth) ? lastMonth : to;
  const meta = new Map(inputs.assumptions.map((a) => [a.key, a]));
  const lines = [];
  for (const p of result.projections) {
    if (monthKey(p.month) < monthKey(from) || monthKey(p.month) > monthKey(effectiveTo)) continue;
    for (const li of p.line_items) {
      const a = meta.get(li.key);
      lines.push({
        key: li.key,
        label: li.label,
        month: p.month,
        amount: li.final_value + (li.fund_paid ?? 0),
        intoFund: li.into_bucket ?? a?.into_bucket ?? null,
        paidFromFund: a?.paid_from_bucket ?? null,
        category: li.category,
        spendCategories: li.spend_categories ?? [],
        type: li.type
      });
    }
  }
  const fundCriteria = [];
  const matched = [];
  if (q.into_fund) {
    fundCriteria.push((l) => sameName(l.intoFund, q.into_fund));
    matched.push(`savings into fund '${q.into_fund}'`);
  }
  if (q.paid_from_fund) {
    fundCriteria.push((l) => sameName(l.paidFromFund, q.paid_from_fund));
    matched.push(`expenses paid from fund '${q.paid_from_fund}'`);
  }
  if (q.fund) {
    fundCriteria.push((l) => sameName(l.intoFund, q.fund) || sameName(l.paidFromFund, q.fund));
    matched.push(`anything saved into or paid from fund '${q.fund}'`);
  }
  const keys = new Set((q.item_keys ?? []).map((k) => k.trim()).filter(Boolean));
  const type = q.type ?? (fundCriteria.length > 0 ? "cost" : "all");
  if (keys.size > 0) matched.push(`items ${[...keys].join(", ")}`);
  if (q.category) matched.push(`category '${q.category}'`);
  if (type !== "all") matched.push(`${type} items only`);
  const pass = (l) => (type === "all" || l.type === type) && (fundCriteria.length === 0 || fundCriteria.some((f) => f(l))) && (keys.size === 0 || keys.has(l.key)) && (!q.category || norm7(l.category) === norm7(q.category) || l.spendCategories.some((c) => norm7(c) === norm7(q.category)));
  const hit = lines.filter(pass);
  const noFilters = fundCriteria.length === 0 && keys.size === 0 && !q.category;
  if (hit.length === 0 && !noFilters) {
    return { ok: false, error: `No plan items matched (${matched.join("; ")}) between ${from.slice(0, 7)} and ${effectiveTo.slice(0, 7)}`, available_funds, available_categories };
  }
  const byItem = new Map();
  const byMonth = new Map();
  for (const l of hit) {
    const it = byItem.get(l.key) ?? { key: l.key, label: l.label, total: 0, months_active: 0 };
    it.total = round27(it.total + l.amount);
    if (l.amount !== 0) it.months_active++;
    byItem.set(l.key, it);
    byMonth.set(l.month, round27((byMonth.get(l.month) ?? 0) + l.amount));
  }
  const out = {
    ok: true,
    range: { from: from.slice(0, 7), to: effectiveTo.slice(0, 7), ...effectiveTo !== to ? { clamped_to: effectiveTo.slice(0, 7) } : {} },
    filters_matched: matched.length > 0 ? matched : ["all items"],
    total: round27(hit.reduce((s, l) => s + l.amount, 0)),
    item_count: byItem.size,
    items: [...byItem.values()].sort((a, b) => b.total - a.total),
    // Every month of the range, including the ones with nothing (0), so a month-by-month breakdown has no gaps.
    months: result.projections.filter((p) => monthKey(p.month) >= monthKey(from) && monthKey(p.month) <= monthKey(effectiveTo)).map((p) => ({ month: p.month.slice(0, 7), total: byMonth.get(p.month) ?? 0 }))
  };
  const fundName = q.fund ?? q.into_fund ?? q.paid_from_fund;
  if (fundName && (q.fund || q.into_fund && !q.paid_from_fund || q.paid_from_fund && !q.into_fund)) {
    const asDeposits = !!q.paid_from_fund && !q.into_fund && !q.fund;
    const other = lines.filter((l) => l.type === "cost" && (asDeposits ? sameName(l.intoFund, fundName) : sameName(l.paidFromFund, fundName)));
    if (!q.fund) {
      const grouped = new Map();
      for (const l of other) {
        const g = grouped.get(l.key) ?? { key: l.key, label: l.label, total: 0 };
        g.total = round27(g.total + l.amount);
        grouped.set(l.key, g);
      }
      out.fund_other_side = {
        description: asDeposits ? `savings deposited into '${fundName}' in the same period` : `expenses '${fundName}' pays in the same period (full planned amounts)`,
        total: round27(other.reduce((s, l) => s + l.amount, 0)),
        items: [...grouped.values()].sort((a, b) => b.total - a.total)
      };
    }
  }
  if (fundName) {
    const sizing = sizeFund(inputs, result, fundName, lines, from, effectiveTo);
    if (sizing) out.fund_sizing = sizing;
  }
  if (effectiveTo !== to) out.note = `The plan only reaches ${effectiveTo.slice(0, 7)}, so the sum stops there.`;
  return out;
}
