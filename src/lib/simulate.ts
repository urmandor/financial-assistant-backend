import { formatMonthLabel } from "./format";
import { addMonths, currentMonthStart, monthKey } from "./months";
import { buildProjection } from "./projection";
import { MAX_REPEAT_EVERY, effectiveRepeat, repeatLabel } from "./repeat";

var round26 = (n) => Math.round(n * 100) / 100;
var pkr = (n) => `PKR ${Math.round(n).toLocaleString("en-US")}`;
export function toMonthStart(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(value.trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[1]}-${m[2]}-01`;
}
function applySimChanges(inputs, changes) {
  const assumptions2 = inputs.assumptions.map((a) => ({ ...a }));
  const adjustments = [...inputs.adjustments];
  const applied = [];
  const errors = [];
  const fundNames = new Set(inputs.buckets.map((b) => b.name.trim().toLowerCase()));
  let newCount = 0;
  const month = (label2, v) => {
    if (v === void 0) return void 0;
    if (v === null || v === "") return null;
    const m = toMonthStart(v);
    if (!m) errors.push(`${label2}: '${String(v)}' is not a month (use YYYY-MM)`);
    return m ?? void 0;
  };
  for (const ch of changes) {
    if (ch.new_item) {
      const n = ch.new_item;
      const label2 = String(n.label ?? "").trim() || "Hypothetical item";
      const value = Number(n.value);
      if (!Number.isFinite(value) || value < 0) {
        errors.push(`new item '${label2}': value must be a number of 0 or more`);
        continue;
      }
      const badFund = [n.paid_from_bucket, n.into_bucket].find((f) => f && !fundNames.has(String(f).trim().toLowerCase()));
      if (badFund) {
        errors.push(`new item '${label2}': no fund called '${badFund}'`);
        continue;
      }
      const start2 = month(`new item '${label2}' start`, n.start_month);
      const end2 = month(`new item '${label2}' end`, n.end_month);
      const recurring = n.is_recurring !== false;
      if (!recurring && !start2) {
        errors.push(`new item '${label2}': a one-off needs start_month`);
        continue;
      }
      assumptions2.push({
        key: `whatif_${++newCount}`,
        label: label2,
        value,
        category: "General",
        assumption_type: n.type === "income" ? "income" : "cost",
        is_recurring: recurring,
        start_month: start2 ?? null,
        end_month: end2 ?? null,
        recurrence: effectiveRepeat({ repeat_every_months: n.repeat_every_months, recurrence: n.recurrence }) === 12 ? "yearly" : "monthly",
        repeat_every_months: effectiveRepeat({ repeat_every_months: n.repeat_every_months, recurrence: n.recurrence }),
        paid_from_bucket: n.paid_from_bucket || null,
        into_bucket: n.into_bucket || null
      });
      applied.push(`Added ${recurring ? "recurring" : "one-off"} ${n.type === "income" ? "income" : "cost"} '${label2}' ${pkr(value)}${start2 ? ` from ${formatMonthLabel(start2)}` : ""}`);
      continue;
    }
    if (!ch.assumption_key) {
      errors.push("a change needs an assumption_key or a new_item");
      continue;
    }
    const target = assumptions2.find((a) => a.key === ch.assumption_key);
    if (!target) {
      errors.push(`no plan item with key '${ch.assumption_key}'`);
      continue;
    }
    const bits = [];
    if (ch.value !== void 0 && ch.value !== null) {
      const v = Number(ch.value);
      if (!Number.isFinite(v) || v < 0) errors.push(`'${target.key}': value must be a number of 0 or more`);
      else {
        target.value = v;
        bits.push(`value ${pkr(v)}`);
      }
    }
    const start = month(`'${target.key}' start_month`, ch.start_month);
    if (start !== void 0) {
      target.start_month = start;
      bits.push(start ? `starts ${formatMonthLabel(start)}` : "no start month");
    }
    const end = month(`'${target.key}' end_month`, ch.end_month);
    if (end !== void 0) {
      target.end_month = end;
      bits.push(end ? `ends ${formatMonthLabel(end)}` : "open-ended");
    }
    if (ch.repeat_every_months !== void 0 || ch.recurrence === "monthly" || ch.recurrence === "yearly") {
      const n = ch.repeat_every_months !== void 0 ? Math.round(Number(ch.repeat_every_months)) : ch.recurrence === "yearly" ? 12 : 1;
      if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT_EVERY) errors.push(`'${target.key}': repeat_every_months must be 1 to ${MAX_REPEAT_EVERY}`);
      else {
        target.repeat_every_months = n;
        target.recurrence = n === 12 ? "yearly" : "monthly";
        bits.push(repeatLabel(n));
        if (n > 1 && !target.start_month) errors.push(`'${target.key}' repeats every ${n} months but has no start_month: set one`);
      }
    }
    if (ch.adjustment) {
      const adj = ch.adjustment;
      const s = toMonthStart(adj.start_month);
      const e = toMonthStart(adj.end_month);
      if (!s || !e || e < s) errors.push(`'${target.key}' adjustment needs valid start_month and end_month`);
      else if (adj.mode !== "override" && adj.mode !== "pause" && adj.mode !== "delta") errors.push(`'${target.key}' adjustment mode must be override, pause or delta`);
      else {
        adjustments.push({ assumption_key: target.key, mode: adj.mode, value: adj.value ?? null, start_month: s, end_month: e, reason: "what-if" });
        bits.push(`${adj.mode}${adj.value !== void 0 && adj.value !== null ? ` ${pkr(Number(adj.value))}` : ""} ${formatMonthLabel(s)} to ${formatMonthLabel(e)}`);
      }
    }
    if (bits.length === 0) errors.push(`'${target.key}': nothing to change`);
    else applied.push(`${target.label} (${target.key}): ${bits.join(", ")}`);
  }
  return { inputs: { ...inputs, assumptions: assumptions2, adjustments }, applied, errors };
}
function summarize(months, fromMonth) {
  const future = months.filter((m) => monthKey(m.month) >= monthKey(fromMonth));
  let lowest = null;
  for (const m of future) if (lowest === null || m.cash_balance < lowest.cash_balance) lowest = m;
  const neg = future.find((m) => m.cash_balance < 0) ?? null;
  const at = (i) => future[i] ? future[i].cash_balance : null;
  return {
    lowest: lowest ? { month: lowest.month, balance: lowest.cash_balance } : null,
    first_negative: neg ? { month: neg.month, balance: neg.cash_balance } : null,
    cash_at_6: at(6),
    cash_at_12: at(12),
    cash_at_end: future.length > 0 ? future[future.length - 1].cash_balance : null
  };
}
function compareProjections(baseline, scenario, opts) {
  const b = summarize(baseline.projections, opts.fromMonth);
  const s = summarize(scenario.projections, opts.fromMonth);
  const futureB = baseline.projections.filter((m) => monthKey(m.month) >= monthKey(opts.fromMonth));
  const futureS = scenario.projections.filter((m) => monthKey(m.month) >= monthKey(opts.fromMonth));
  const totalDiff = round26(futureS.reduce((x, m) => x + m.net, 0) - futureB.reduce((x, m) => x + m.net, 0));
  const affordable = s.first_negative === null;
  const baselineNeg = b.first_negative !== null;
  const text5 = affordable ? `Affordable: cash never drops below zero; the lowest is ${s.lowest ? `${pkr(s.lowest.balance)} in ${formatMonthLabel(s.lowest.month)}` : "n/a"}.${baselineNeg ? ` (Without this change cash already goes negative in ${formatMonthLabel(b.first_negative.month)}.)` : ""}` : `Not affordable: cash goes negative in ${formatMonthLabel(s.first_negative.month)} (${pkr(s.first_negative.balance)}) and bottoms out at ${pkr(s.lowest.balance)} in ${formatMonthLabel(s.lowest.month)}.${baselineNeg ? ` Cash already goes negative in ${formatMonthLabel(b.first_negative.month)} without this change.` : " Without this change cash stays above zero."}`;
  const funds = scenario.funds.map((sf) => {
    const bf = baseline.funds.find((x) => x.name === sf.name);
    const total = (f) => round26((f?.months ?? []).filter((m) => monthKey(m.month) >= monthKey(opts.fromMonth)).reduce((x, m) => x + m.shortfall, 0));
    return {
      fund: sf.name,
      baseline_first_shortfall: bf?.first_shortfall?.month ?? null,
      scenario_first_shortfall: sf.first_shortfall?.month ?? null,
      baseline_total_shortfall: total(bf),
      scenario_total_shortfall: total(sf)
    };
  }).filter((f) => f.baseline_total_shortfall > 0 || f.scenario_total_shortfall > 0);
  const focus = (opts.focusMonths ?? []).flatMap((fm) => {
    const key = fm.slice(0, 7);
    const bm = baseline.projections.find((m) => m.month.slice(0, 7) === key);
    const sm = scenario.projections.find((m) => m.month.slice(0, 7) === key);
    if (!bm || !sm) return [];
    const pick = (m) => ({ spending: m.spending, funds_net: m.funds_net, cash_balance: m.cash_balance });
    const bb = pick(bm);
    const ss = pick(sm);
    return [
      {
        month: bm.month,
        baseline: bb,
        scenario: ss,
        delta: { spending: round26(ss.spending - bb.spending), funds_net: round26(ss.funds_net - bb.funds_net), cash_balance: round26(ss.cash_balance - bb.cash_balance) }
      }
    ];
  });
  return {
    scenario_applied: opts.applied,
    errors: opts.errors,
    saved: false,
    horizon: { from: futureS[0]?.month ?? opts.fromMonth, to: futureS[futureS.length - 1]?.month ?? opts.fromMonth },
    verdict: {
      affordable,
      baseline_already_negative: baselineNeg,
      lowest_cash: s.lowest ? { month: s.lowest.month, amount: s.lowest.balance } : null,
      first_negative_month: s.first_negative?.month ?? null,
      text: text5
    },
    baseline: b,
    scenario: s,
    difference: {
      cash_at_end: b.cash_at_end !== null && s.cash_at_end !== null ? round26(s.cash_at_end - b.cash_at_end) : null,
      total_cash_over_horizon: totalDiff,
      lowest: b.lowest && s.lowest ? round26(s.lowest.balance - b.lowest.balance) : null
    },
    funds,
    focus,
    note: "This is a what-if only: nothing was saved or changed. Offer to apply it if the user wants."
  };
}
export const SIM_DEFAULT_START = "2026-08-01";
export function simulate(inputs, changes, opts) {
  const now = opts.now ?? new Date();
  const months = Math.min(60, Math.max(6, Math.round(opts.months ?? 24)));
  const startMonth = opts.startMonth ?? SIM_DEFAULT_START;
  const from = currentMonthStart(now);
  const needed = monthKey(addMonths(from, months)) - monthKey(startMonth);
  const run = { months: Math.max(months, needed), startMonth };
  const applied = applySimChanges(inputs, changes);
  return compareProjections(buildProjection(inputs, run, now), buildProjection(applied.inputs, run, now), {
    fromMonth: from,
    focusMonths: opts.focusMonths,
    applied: applied.applied,
    errors: applied.errors
  });
}
