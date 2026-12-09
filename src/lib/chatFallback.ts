import type { ChatToolOutcome } from "./chatTypes";
import { isReadOnlyTool } from "./toolRegistry";

var LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var formatMonthLabel2 = (iso) => {
  const [year, month] = iso.split("-").map(Number);
  return `${LONG_MONTHS[month - 1]} ${year}`;
};
var pkr2 = (n) => "PKR " + Math.round(Number(n)).toLocaleString("en-US");
var NOTE = "I could not write a summary, so these are the raw figures:";
function describeMonthRow(m) {
  const spending = m.spending ?? m.costs;
  const funds = m.funds_net ?? 0;
  const fundsPart = funds > 0 ? `, moved to funds ${pkr2(funds)}` : funds < 0 ? `, paid out of funds ${pkr2(Math.abs(funds))}` : "";
  const cashOut = Math.round(m.costs) !== Math.round(spending) ? ` (cash out ${pkr2(m.costs)})` : "";
  return `- ${formatMonthLabel2(m.month.slice(0, 7) + "-01")}: spending ${pkr2(spending)}, income ${pkr2(m.income)}${fundsPart}, cash balance ${pkr2(m.cash_balance)}${cashOut}`;
}
function projectionFallback(rows2) {
  if (rows2.length === 0) return null;
  return `${NOTE}
${rows2.slice(0, 12).map(describeMonthRow).join("\n")}`;
}
function simulationFallback(r) {
  const lines = [r.verdict.text];
  if (r.scenario_applied.length > 0) lines.push(`Scenario: ${r.scenario_applied.join("; ")}.`);
  if (r.errors.length > 0) lines.push(`Could not apply: ${r.errors.join("; ")}.`);
  if (r.scenario.cash_at_12 !== null) lines.push(`Cash balance in 12 months: ${pkr2(r.scenario.cash_at_12)} (${pkr2(r.baseline.cash_at_12 ?? 0)} without the change).`);
  if (r.difference.cash_at_end !== null) {
    const d = r.difference.cash_at_end;
    lines.push(`By ${formatMonthLabel2(r.horizon.to.slice(0, 7) + "-01")} cash is ${pkr2(Math.abs(d))} ${d >= 0 ? "higher" : "lower"} than the current plan.`);
  }
  for (const f of r.funds) {
    if (f.scenario_first_shortfall) lines.push(`${f.fund} falls short from ${formatMonthLabel2(f.scenario_first_shortfall.slice(0, 7) + "-01")} (total ${pkr2(f.scenario_total_shortfall)}).`);
  }
  for (const m of r.focus) {
    lines.push(`- ${formatMonthLabel2(m.month.slice(0, 7) + "-01")}: cash ${pkr2(m.scenario.cash_balance)} (${pkr2(m.baseline.cash_balance)} now), spending ${pkr2(m.scenario.spending)}.`);
  }
  lines.push("Nothing was saved. Say the word and I can apply this to your plan.");
  return `${NOTE}
${lines.join("\n")}`;
}
export function readOnlyFallback(calls, results) {
  const breakdowns = calls.flatMap((call, i) => {
    const output = results[i]?.output;
    if (call.name !== "get_spending_breakdown" || !Number.isFinite(output?.total_amount)) return [];
    const label = output.kind === "income" ? "Income" : output.kind === "all" ? "Total activity" : "Spending";
    const filter = [output.filters?.category, output.filters?.merchant_contains].filter(Boolean).join(", ");
    return [`${label}${filter ? " (" + filter + ")" : ""} from ${output.from} to ${output.to}: ${pkr2(output.total_amount)}.`];
  });
  if (breakdowns.length) return breakdowns.join("\n");
  const sim = calls.findIndex((fc) => fc.name === "simulate_plan");
  if (sim !== -1) {
    const out2 = results[sim]?.output;
    if (out2?.verdict) return simulationFallback(out2);
  }
  const i = calls.findIndex((fc) => fc.name === "get_projection_summary");
  if (i === -1) return null;
  const out = results[i]?.output;
  const args = calls[i].args ?? {};
  const wanted = new Set([
    ...args.focus_month ? [String(args.focus_month).slice(0, 7)] : [],
    ...Array.isArray(args.focus_months) ? args.focus_months.map((m) => String(m).slice(0, 7)) : []
  ]);
  const rows2 = (out?.monthly ?? []).filter((m) => wanted.size === 0 || wanted.has(m.month.slice(0, 7)));
  return projectionFallback(rows2);
}
export function actionReceipt(outcomes: ChatToolOutcome[]) {
  const lines = outcomes.flatMap((outcome) => {
    if (outcome.status !== "success" || isReadOnlyTool(outcome.name)) return [];
    const name = outcome.name.replace(/_/g, " ");
    const result = outcome.result as { apply_error?: string; plan_impact?: { summary?: string } } | null;
    return [`- ${name}: done.`, result?.apply_error, result?.plan_impact?.summary].filter(Boolean);
  });
  return lines.length ? `Confirmed changes:\n${lines.join("\n")}` : null;
}
