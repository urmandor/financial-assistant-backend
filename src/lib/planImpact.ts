import { addMonths, currentMonthStart, monthKey } from "./months";
import { buildProjection } from "./projection";
import { SIM_DEFAULT_START } from "./simulate";
import { getPlanImpactTools } from "./toolRegistry";

function planAffectingTools() {
  return getPlanImpactTools();
}
var IMPACT_THRESHOLD = 1e3;
var HORIZON_MONTHS = 24;
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var label = (iso) => {
  const [y, m] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
var pkr3 = (n) => `PKR ${Math.round(n).toLocaleString("en-US")}`;
var round28 = (n) => Math.round(n * 100) / 100;
function snapshotOf(result, fromMonth) {
  const future = result.projections.filter((m) => monthKey(m.month) >= monthKey(fromMonth));
  let lowest = null;
  for (const m of future) if (lowest === null || m.cash_balance < lowest.amount) lowest = { month: m.month, amount: m.cash_balance };
  const negatives = future.filter((m) => m.cash_balance < 0);
  const shortfall = {};
  for (const f of result.funds) {
    shortfall[f.name] = round28(f.months.filter((m) => monthKey(m.month) >= monthKey(fromMonth)).reduce((x, m) => x + m.shortfall, 0));
  }
  return {
    lowest,
    first_negative_month: negatives[0]?.month ?? null,
    negative_months: negatives.length,
    cash_at_6: future[6]?.cash_balance ?? null,
    cash_at_12: future[12]?.cash_balance ?? null,
    cash_at_end: future.length > 0 ? future[future.length - 1].cash_balance : null,
    fund_shortfall_total: shortfall
  };
}
function compareSnapshots(before, after) {
  const dLow = before.lowest && after.lowest ? round28(after.lowest.amount - before.lowest.amount) : null;
  const d12 = before.cash_at_12 !== null && after.cash_at_12 !== null ? round28(after.cash_at_12 - before.cash_at_12) : null;
  const dEnd = before.cash_at_end !== null && after.cash_at_end !== null ? round28(after.cash_at_end - before.cash_at_end) : null;
  const dNeg = after.negative_months - before.negative_months;
  const T = IMPACT_THRESHOLD;
  const lowUp = (dLow ?? 0) > T;
  const lowDown = (dLow ?? 0) < -T;
  const endUp = (dEnd ?? 0) > T;
  const endDown = (dEnd ?? 0) < -T;
  let verdict;
  if (!lowUp && !lowDown && !endUp && !endDown && dNeg === 0) verdict = "about the same";
  else if ((lowUp || dNeg < 0) && !endDown && dNeg <= 0 && !lowDown) verdict = "better";
  else if ((lowDown || dNeg > 0) && !endUp && dNeg >= 0 && !lowUp) verdict = "worse";
  else if (!lowUp && !lowDown && dNeg === 0 && endUp) verdict = "better";
  else if (!lowUp && !lowDown && dNeg === 0 && endDown) verdict = "worse";
  else verdict = "mixed";
  const names = new Set([...Object.keys(before.fund_shortfall_total), ...Object.keys(after.fund_shortfall_total)]);
  const fundChanges = [...names].map((fund) => ({ fund, before: before.fund_shortfall_total[fund] ?? 0, after: after.fund_shortfall_total[fund] ?? 0 })).filter((f) => Math.abs(f.after - f.before) > 0.5);
  const identical = (dLow ?? 0) === 0 && (d12 ?? 0) === 0 && (dEnd ?? 0) === 0 && dNeg === 0 && fundChanges.length === 0;
  const parts = [];
  if (!identical && before.lowest && after.lowest) {
    parts.push(`lowest cash ${pkr3(before.lowest.amount)} (${label(before.lowest.month)}) to ${pkr3(after.lowest.amount)} (${label(after.lowest.month)})`);
  }
  if (!identical && before.cash_at_12 !== null && after.cash_at_12 !== null) parts.push(`cash in 12 months ${pkr3(before.cash_at_12)} to ${pkr3(after.cash_at_12)}`);
  if (before.first_negative_month !== after.first_negative_month) {
    parts.push(
      after.first_negative_month ? `cash now goes negative in ${label(after.first_negative_month)}${before.first_negative_month ? ` (was ${label(before.first_negative_month)})` : " (it did not before)"}` : `cash no longer goes negative (it did in ${label(before.first_negative_month)})`
    );
  }
  for (const f of fundChanges) parts.push(`${f.fund} shortfall ${pkr3(f.before)} to ${pkr3(f.after)}`);
  const head2 = verdict === "about the same" ? "About the same" : verdict.charAt(0).toUpperCase() + verdict.slice(1);
  return {
    verdict,
    before,
    after,
    deltas: { lowest: dLow, cash_at_12: d12, cash_at_end: dEnd, negative_months: dNeg },
    fund_shortfall_changes: fundChanges,
    summary: `${head2}: ${parts.length > 0 ? parts.join("; ") : "the projection is unchanged"}.`,
    note: "Computed by the server from the plan before and after this request. Quote these figures only."
  };
}
var runWindow = (from) => ({ months: Math.max(HORIZON_MONTHS, monthKey(addMonths(from, HORIZON_MONTHS)) - monthKey(SIM_DEFAULT_START)), startMonth: SIM_DEFAULT_START });
export async function beginPlanImpact(calls, loader, now = new Date()) {
  const affecting = planAffectingTools();
  if (!calls.some((c) => c.name && affecting.has(c.name))) return null;
  try {
    const baselineInputs = await loader();
    const from = currentMonthStart(now);
    return { fromMonth: from, baselineInputs, before: snapshotOf(buildProjection(baselineInputs, runWindow(from), now), from) };
  } catch (err) {
    console.error("Plan impact baseline failed:", err instanceof Error ? err.message : "unknown");
    return null;
  }
}
export async function finishPlanImpact(ctx, loader, executedCalls, functionResults, now = new Date()) {
  if (!ctx) return null;
  const affecting = planAffectingTools();
  const idx = executedCalls.map((c, i) => c.name && affecting.has(c.name) ? i : -1).filter((i) => i >= 0);
  const succeeded = idx.filter((i) => {
    const out = functionResults[i]?.output;
    return out !== void 0 && out.success !== false;
  });
  if (succeeded.length === 0) return null;
  try {
    const afterInputs = await loader();
    const after = snapshotOf(buildProjection(afterInputs, runWindow(ctx.fromMonth), now), ctx.fromMonth);
    const impact = compareSnapshots(ctx.before, after);
    for (const i of succeeded) {
      const holder = functionResults[i];
      if (!holder.output || typeof holder.output !== "object") continue;
      holder.output.plan_impact = impact;
      const args = executedCalls[i].args ?? {};
      const key = typeof args.key === "string" ? args.key : typeof args.assumption_key === "string" ? args.assumption_key : null;
      if (key) {
        const b = ctx.baselineInputs;
        holder.output.previous_state = {
          item: b.assumptions.find((a) => a.key === key) ?? null,
          adjustments: b.adjustments.filter((a) => a.assumption_key === key),
          escalation_rules: b.escalationRules.filter((r) => r.assumption_key === key)
        };
      }
    }
    return impact;
  } catch (err) {
    console.error("Plan impact after-snapshot failed:", err instanceof Error ? err.message : "unknown");
    return null;
  }
}
