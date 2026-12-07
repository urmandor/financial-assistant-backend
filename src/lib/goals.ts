import { isMissingColumnError } from "./kinds";
import { addMonths, currentMonthStart, monthKey } from "./months";
import { projectMonths, runFundForecast } from "./projection";

var CONTRIBUTION_HORIZON_MONTHS = 60;
var FUND_FORECAST_MONTHS = 60;
function orderGoalsForAllocation(goals2) {
  const byName = new Map(goals2.map((g) => [g.name, g]));
  const cmp = (a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.name.localeCompare(b.name);
  const roots = goals2.filter((g) => !g.after_goal || !byName.has(g.after_goal) || g.after_goal === g.name).sort(cmp);
  const placed = new Set(roots.map((g) => g.name));
  const ordered = [...roots];
  let pending = goals2.filter((g) => !placed.has(g.name)).sort(cmp);
  while (pending.length > 0) {
    const ready = pending.filter((g) => placed.has(g.after_goal));
    if (ready.length === 0) {
      for (const g of pending) {
        ordered.push(g);
        placed.add(g.name);
      }
      break;
    }
    for (const g of ready) {
      ordered.push(g);
      placed.add(g.name);
    }
    pending = pending.filter((g) => !placed.has(g.name));
  }
  return ordered;
}
function allocateFundGoals(goals2, series) {
  const out = new Map();
  const earlierTargets = new Map();
  for (const goal of orderGoalsForAllocation(goals2)) {
    const key = (goal.bucket_name ?? "").trim().toLowerCase();
    const pts = key ? series.get(key) : void 0;
    if (!pts) continue;
    const target = Number(goal.target_amount);
    const before = earlierTargets.get(key) ?? 0;
    const pred = goal.after_goal ? out.get(goal.after_goal) : void 0;
    const gateIdx = pred ? pred.completionIdx : 0;
    const alloc = pts.map((balance, p) => {
      if (gateIdx === null || p < gateIdx) return 0;
      return Math.max(0, Math.min(target, balance - before));
    });
    const completionIdx = target > 0 ? alloc.findIndex((a) => a >= target) : 0;
    const startIdx = alloc.findIndex((a) => a > 0);
    out.set(goal.name, { alloc, completionIdx: completionIdx < 0 ? null : completionIdx, startIdx: startIdx < 0 ? null : startIdx });
    earlierTargets.set(key, before + Math.max(0, target));
  }
  return out;
}
var monthOfPoint = (nowMonth, idx) => addMonths(nowMonth, Math.max(idx - 1, 0));
var round22 = (n) => Math.round(n * 100) / 100;
function computeProgress(goal, bucketBalances, bucketContributions, nowMonth, schedule = null, fund = null) {
  const target = Number(goal.target_amount);
  const progressAmount = fund ? fund.alloc[0] : goal.bucket_name && bucketBalances.has(goal.bucket_name) ? bucketBalances.get(goal.bucket_name) : Number(goal.current_amount);
  const progressPct = target > 0 ? Math.max(0, Math.round(progressAmount / target * 1e3) / 10) : 0;
  const monthlyContribution = Number(goal.monthly_contribution ?? 0);
  const remaining = Math.max(0, target - progressAmount);
  const hasDeadline = goal.target_date !== null;
  const monthsRemaining = hasDeadline ? Math.max(0, monthKey(goal.target_date) - monthKey(nowMonth)) : null;
  const bucketContribution = goal.bucket_name ? bucketContributions.get(goal.bucket_name) ?? 0 : 0;
  let plannedMonthly = monthlyContribution > 0 ? monthlyContribution : bucketContribution > 0 ? bucketContribution : 0;
  let plannedByDeadline = null;
  let planCompletionMonth;
  if (schedule) {
    const window2 = schedule.amounts.slice(0, monthsRemaining ?? 1);
    const active = window2.filter((a) => a > 0);
    plannedByDeadline = window2.reduce((s, a) => s + a, 0);
    plannedMonthly = active.length > 0 ? plannedByDeadline / active.length : schedule.amounts.find((a) => a > 0) ?? 0;
    let cumulative = 0;
    planCompletionMonth = null;
    for (let i = 0; i < schedule.amounts.length && remaining > 0; i++) {
      cumulative += schedule.amounts[i];
      if (cumulative >= remaining) {
        planCompletionMonth = addMonths(nowMonth, i + 1);
        break;
      }
    }
  }
  let fundCompletion;
  let fundStart;
  let fundAtDeadline = null;
  if (fund) {
    const last = fund.alloc.length - 1;
    const at = (p) => fund.alloc[Math.min(p, last)];
    fundAtDeadline = hasDeadline ? at(monthsRemaining) : at(0);
    const horizon = Math.min(hasDeadline ? Math.max(monthsRemaining, 1) : 1, last);
    plannedMonthly = Math.max(0, (at(horizon) - at(0)) / horizon);
    fundCompletion = remaining > 0 && fund.completionIdx !== null && fund.completionIdx >= 1 ? monthOfPoint(nowMonth, fund.completionIdx) : null;
    fundStart = fund.startIdx === null ? null : fund.startIdx === 0 ? nowMonth : monthOfPoint(nowMonth, fund.startIdx);
  }
  const requiredMonthly = hasDeadline && remaining > 0 ? remaining / Math.max(monthsRemaining, 1) : 0;
  const projectedAtDeadline = fundAtDeadline ?? progressAmount + (plannedByDeadline ?? plannedMonthly * (monthsRemaining ?? 0));
  const projectedCompletionMonth = fund ? fundCompletion ?? null : planCompletionMonth !== void 0 ? planCompletionMonth : plannedMonthly > 0 && remaining > 0 ? addMonths(nowMonth, Math.ceil(remaining / plannedMonthly)) : null;
  const shortfall = hasDeadline ? Math.max(0, target - projectedAtDeadline) : 0;
  let status;
  if (remaining === 0) status = "funded";
  else if (!hasDeadline) status = "no_deadline";
  else if (monthKey(goal.target_date) < monthKey(nowMonth)) status = "overdue";
  else if (projectedAtDeadline >= target) status = "on_track";
  else status = "behind";
  return {
    ...goal,
    target_amount: target,
    current_amount: Number(goal.current_amount),
    monthly_contribution: monthlyContribution,
    progress_amount: progressAmount,
    progress_pct: progressPct,
    remaining_amount: round22(remaining),
    months_remaining: monthsRemaining,
    planned_monthly: round22(plannedMonthly),
    required_monthly: round22(requiredMonthly),
    projected_at_deadline: round22(projectedAtDeadline),
    projected_completion_month: projectedCompletionMonth,
    shortfall: round22(shortfall),
    status,
    contribution_assumption_key: goal.contribution_assumption_key ?? null,
    contribution_item: schedule ? schedule.item : null,
    after_goal: goal.after_goal ?? null,
    // Where the estimate comes from: the fund's forecast, the linked plan item / contribution, or nothing.
    estimate_source: fund ? "fund" : schedule ? "plan" : plannedMonthly > 0 ? "contribution" : "none",
    estimated_start_month: fund ? fundStart ?? null : schedule ? (() => {
      const i = schedule.amounts.findIndex((a) => a > 0);
      return i < 0 ? null : addMonths(nowMonth, i);
    })() : plannedMonthly > 0 ? nowMonth : null,
    estimated_completion_month: projectedCompletionMonth,
    // True when money is expected but the goal is not funded within the 5-year forecast window.
    estimate_beyond_window: remaining > 0 && projectedCompletionMonth === null && (fund !== null || plannedMonthly > 0)
  };
}
async function loadContributionSchedules(supabase, goals2, nowMonth, pre) {
  const out = new Map();
  const keys = [...new Set(goals2.map((g) => g.contribution_assumption_key).filter((k) => !!k))];
  if (keys.length === 0) return out;
  const wanted = new Set(keys);
  const [assumptions2, rules2, adjustments] = pre ? [
    { data: pre.assumptions.filter((a) => wanted.has(a.key)), error: null },
    { data: pre.escalationRules.filter((r) => wanted.has(r.assumption_key)), error: null },
    { data: pre.adjustments.filter((a) => wanted.has(a.assumption_key)), error: null }
  ] : await Promise.all([
    supabase.from("assumptions").select("*").in("key", keys),
    supabase.from("escalation_rules").select("*").in("assumption_key", keys),
    supabase.from("adjustments").select("*").in("assumption_key", keys)
  ]);
  if (assumptions2.error || rules2.error || adjustments.error) return out;
  const costs = (assumptions2.data ?? []).filter((a) => a.assumption_type === "cost");
  if (costs.length === 0) return out;
  const months = projectMonths(
    costs,
    rules2.data ?? [],
    adjustments.data ?? [],
    { startMonth: nowMonth, numMonths: CONTRIBUTION_HORIZON_MONTHS, startingCashBalance: 0, asOfMonth: nowMonth }
  );
  for (const a of costs) {
    out.set(a.key, {
      item: { key: a.key, label: a.label },
      amounts: months.map((m) => m.line_items.find((li) => li.key === a.key)?.final_value ?? 0)
    });
  }
  return out;
}
export async function listGoals(supabase, now = new Date(), pre) {
  const { data: goals2, error } = pre ? { data: pre.goals, error: null } : await supabase.from("goals").select("*");
  if (error) {
    return { data: null, error };
  }
  const { data: buckets2, error: bucketsError } = pre ? { data: pre.buckets, error: null } : await supabase.from("buckets").select("name, current_balance, monthly_contribution");
  if (bucketsError) {
    return { data: null, error: bucketsError };
  }
  const bucketBalances = new Map((buckets2 ?? []).map((b) => [b.name, Number(b.current_balance)]));
  const bucketContributions = new Map(
    (buckets2 ?? []).map((b) => [b.name, Number(b.monthly_contribution ?? 0)])
  );
  const nowMonth = currentMonthStart(now);
  const sorted = (goals2 ?? []).sort((a, b) => {
    if (a.horizon !== b.horizon) return a.horizon === "short" ? -1 : 1;
    if (a.target_date === b.target_date) return a.name.localeCompare(b.name);
    if (a.target_date === null) return 1;
    if (b.target_date === null) return -1;
    return a.target_date < b.target_date ? -1 : 1;
  });
  const schedules = await loadContributionSchedules(supabase, sorted, nowMonth, pre);
  const fundGoals = sorted.filter((g) => g.bucket_name && bucketBalances.has(g.bucket_name));
  let estimates = new Map();
  if (fundGoals.length > 0) {
    let series = new Map();
    try {
      series = await runFundForecast(supabase, now, FUND_FORECAST_MONTHS, fundGoals.map((g) => g.bucket_name), pre);
    } catch (err) {
      console.warn("Goals: fund forecast failed, using flat balances");
    }
    for (const g of fundGoals) {
      const key = g.bucket_name.trim().toLowerCase();
      if (!series.has(key)) series.set(key, Array(FUND_FORECAST_MONTHS + 1).fill(bucketBalances.get(g.bucket_name) ?? 0));
    }
    estimates = allocateFundGoals(fundGoals, series);
  }
  return {
    data: sorted.map(
      (g) => computeProgress(
        g,
        bucketBalances,
        bucketContributions,
        nowMonth,
        g.contribution_assumption_key ? schedules.get(g.contribution_assumption_key) ?? null : null,
        estimates.get(g.name) ?? null
      )
    ),
    error: null
  };
}
export async function upsertGoal(supabase, input) {
  if (input.bucket_name) {
    const { data: bucket, error: bucketError } = await supabase.from("buckets").select("name").eq("name", input.bucket_name).maybeSingle();
    if (bucketError) {
      return { data: null, error: bucketError };
    }
    if (!bucket) {
      return { data: null, error: new Error(`Bucket "${input.bucket_name}" not found`) };
    }
  }
  if (input.funds_assumption_key) {
    const { data: assumption, error: assumptionError } = await supabase.from("assumptions").select("key").eq("key", input.funds_assumption_key).maybeSingle();
    if (assumptionError) {
      return { data: null, error: assumptionError };
    }
    if (!assumption) {
      return { data: null, error: new Error(`Assumption "${input.funds_assumption_key}" not found`) };
    }
  }
  if (input.contribution_assumption_key) {
    const { data: item, error: itemError } = await supabase.from("assumptions").select("key, assumption_type").eq("key", input.contribution_assumption_key).maybeSingle();
    if (itemError) return { data: null, error: itemError };
    if (!item) return { data: null, error: new Error(`Plan item "${input.contribution_assumption_key}" not found`) };
    if (item.assumption_type !== "cost") {
      return { data: null, error: new Error(`Plan item "${input.contribution_assumption_key}" is not a cost item, so it cannot fund a goal`) };
    }
  }
  if (input.after_goal) {
    const { data: all, error: allError } = await supabase.from("goals").select("*");
    if (allError) return { data: null, error: allError };
    const rows2 = all ?? [];
    const target = rows2.find((r) => r.name === input.after_goal);
    if (!target) return { data: null, error: new Error(`Goal "${input.after_goal}" not found`) };
    if (input.after_goal === input.name) return { data: null, error: new Error("A goal cannot start after itself") };
    const next = new Map(rows2.map((r) => [r.name, r.after_goal ?? null]));
    let cursor = input.after_goal;
    for (let hops = 0; cursor && hops <= rows2.length; hops++) {
      if (cursor === input.name) return { data: null, error: new Error(`That would make a cycle: "${input.after_goal}" already starts after "${input.name}"`) };
      cursor = next.get(cursor) ?? null;
    }
  }
  const { data: existing, error: fetchError } = await supabase.from("goals").select("id").eq("name", input.name).maybeSingle();
  if (fetchError) {
    return { data: null, error: fetchError };
  }
  if (!existing && input.target_amount === void 0) {
    return { data: null, error: new Error(`target_amount is required to create a new goal ("${input.name}")`) };
  }
  const provided = {};
  if (input.target_amount !== void 0) provided.target_amount = input.target_amount;
  if (input.description !== void 0) provided.description = input.description;
  if (input.horizon !== void 0) provided.horizon = input.horizon;
  if (input.current_amount !== void 0) provided.current_amount = input.current_amount;
  if (input.target_date !== void 0) provided.target_date = input.target_date;
  if (input.bucket_name !== void 0) provided.bucket_name = input.bucket_name;
  if (input.monthly_contribution !== void 0) provided.monthly_contribution = input.monthly_contribution;
  if (input.funds_assumption_key !== void 0) provided.funds_assumption_key = input.funds_assumption_key;
  if (input.contribution_assumption_key !== void 0) provided.contribution_assumption_key = input.contribution_assumption_key;
  if (input.after_goal !== void 0) provided.after_goal = input.after_goal;
  const result = await (async () => {
    if (existing) {
      if (Object.keys(provided).length === 0) {
        return supabase.from("goals").select().eq("id", existing.id).single();
      }
      return supabase.from("goals").update(provided).eq("id", existing.id).select().single();
    }
    return supabase.from("goals").insert({ name: input.name, ...provided, ...input.user_id ? { user_id: input.user_id } : {} }).select().single();
  })();
  if (result.error && input.contribution_assumption_key !== void 0 && isMissingColumnError(result.error)) {
    return {
      data: null,
      error: new Error("Linking a plan item to a goal needs database/alter-goals-contribution-key.sql to be run first")
    };
  }
  if (result.error && input.after_goal !== void 0 && isMissingColumnError(result.error)) {
    return { data: null, error: new Error("Ordering goals needs database/alter-goals-priority.sql to be run first") };
  }
  return result;
}
export async function removeGoal(supabase, name) {
  return supabase.from("goals").delete().eq("name", name);
}
