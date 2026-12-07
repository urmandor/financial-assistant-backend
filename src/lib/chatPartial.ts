function describeCall(fc) {
  const a = fc.args ?? {};
  const name = String(fc.name ?? "action").replace(/_/g, " ");
  const subject = [a.assumption_key, a.key, a.name, a.bucket_name, a.category, a.merchant, a.person].find((v) => typeof v === "string" && v);
  const extra = [
    a.escalation_pct !== void 0 ? `${Math.round(Number(a.escalation_pct) * 1e3) / 10}%` : "",
    a.trigger_month ? `month ${a.trigger_month}` : "",
    typeof a.mode === "string" ? a.mode : "",
    a.value !== void 0 && a.value !== null ? String(a.value) : ""
  ].filter((x) => x !== "").join(" ");
  return `${name}${subject ? ` for ${subject}` : ""}${extra ? ` (${extra})` : ""}`;
}
export function partialReport(done, skipped) {
  const shown = skipped.slice(0, 25).map((fc) => `- ${describeCall(fc)}`);
  const more = skipped.length > shown.length ? `
- ...and ${skipped.length - shown.length} more` : "";
  return [
    `I did ${done.length} of ${done.length + skipped.length} requested steps before reaching this request's limit.`,
    `NOT done yet (${skipped.length}):`,
    shown.join("\n") + more,
    'You can ask about the remaining items separately.'
  ].join("\n");
}
var ANSWER_RESERVE = 3;
var IMPACT_RESERVE = 5;
var MIN_PER_CALL = 2;
export function toolLimit(budget, withImpact) {
  return budget.cap - ANSWER_RESERVE - (withImpact ? IMPACT_RESERVE : 0);
}
export function canStartCall(budget, limit, alreadyOut) {
  return !alreadyOut && budget.count + MIN_PER_CALL <= limit;
}
