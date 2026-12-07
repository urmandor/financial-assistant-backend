export async function bulkSetEscalationRules(supabase, calls, userId) {
  const out = new Map();
  const valid = [];
  for (const call of calls) {
    const a = call.args ?? {};
    const key = String(a.assumption_key ?? "").trim();
    const pct = Number(a.escalation_pct);
    const month = Number(a.trigger_month);
    if (!key || Number.isNaN(pct) || Number.isNaN(month) || month < 1 || month > 12) continue;
    valid.push({ call, row: { assumption_key: key, escalation_pct: pct, trigger_month: month, start_month: a.start_month ? String(a.start_month) : null, ...userId ? { user_id: userId } : {} } });
  }
  if (valid.length < 2) return { outputs: out };
  const { error } = await supabase.from("escalation_rules").insert(valid.map((v) => v.row));
  if (error) return { outputs: out, error: error.message };
  for (const v of valid) {
    out.set(v.call, { output: { success: true, assumption_key: v.row.assumption_key, escalation_pct: v.row.escalation_pct, trigger_month: v.row.trigger_month } });
  }
  return { outputs: out };
}
var VALID_MODES = ["override", "pause", "delta"];
export async function bulkSetAdjustments(supabase, calls, assumptions2, adjustments, userId) {
  const out = new Map();
  const plan = [];
  for (const call of calls) {
    const a = call.args ?? {};
    const key = String(a.assumption_key ?? "").trim();
    const mode = String(a.mode ?? "").trim();
    const start = a.start_month ? String(a.start_month) : "";
    let end = a.end_month ? String(a.end_month) : "";
    const value = a.value !== void 0 && a.value !== null ? Number(a.value) : null;
    if (key && start && !end) end = assumptions2.find((x) => x.key === key)?.end_month ?? "2099-12-01";
    if (!key || !VALID_MODES.includes(mode) || !start || !end) continue;
    if ((mode === "override" || mode === "delta") && (value === null || Number.isNaN(value))) continue;
    plan.push({ call, row: { assumption_key: key, mode, value, start_month: start, end_month: end, reason: a.reason ? String(a.reason) : null, ...userId ? { user_id: userId } : {} } });
  }
  if (plan.length === 0) return { outputs: out };
  for (const p of plan) {
    const same = (r) => r.assumption_key === p.row.assumption_key && r.mode === p.row.mode && String(r.start_month).slice(0, 10) === p.row.start_month;
    if (adjustments.some(same)) {
      const { error: error2 } = await supabase.from("adjustments").delete().eq("assumption_key", p.row.assumption_key).eq("mode", p.row.mode).eq("start_month", p.row.start_month);
      if (error2) return { outputs: new Map(), error: error2.message };
      for (let i = adjustments.length - 1; i >= 0; i--) if (same(adjustments[i])) adjustments.splice(i, 1);
    }
  }
  const { error } = await supabase.from("adjustments").insert(plan.map((p) => p.row));
  if (error) return { outputs: new Map(), error: error.message };
  for (const p of plan) adjustments.push(p.row);
  for (const p of plan) {
    const now = adjustments.filter((r) => r.assumption_key === p.row.assumption_key).sort((x, y) => String(x.start_month) < String(y.start_month) ? -1 : 1).map((r) => ({ mode: r.mode, value: r.value, from: String(r.start_month).slice(0, 7), to: String(r.end_month).slice(0, 7) }));
    out.set(p.call, {
      output: {
        success: true,
        assumption_key: p.row.assumption_key,
        mode: p.row.mode,
        value: p.row.value,
        start_month: p.row.start_month,
        end_month: p.row.end_month,
        note: "Both months are inclusive. Repeat the exact range back to the user, and check this list covers every month the user asked for.",
        adjustments_now_on_item: now
      }
    });
  }
  return { outputs: out };
}
