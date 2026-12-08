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
// One original write, at most one replay, and a lookup after each ambiguous response.
async function executeAdjustmentOperation(supabase, rows) {
  const operationId = crypto.randomUUID();
  const args = { p_operation_id: operationId, p_rows: rows };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error, status } = await supabase.rpc("execute_chat_adjustment_operation", args);
      if (!error && Array.isArray(data)) return { data };
      // A database or PostgREST rejection with a definitive client status did not commit.
      if (attempt === 0 && error && status >= 400 && status < 500 && status !== 408) {
        return { error: "adjustment_write_rejected" };
      }
    } catch {
      // The server may have committed before the transport failed.
    }

    try {
      const { data, error } = await supabase.rpc("get_chat_adjustment_operation", {
        p_operation_id: operationId,
      });
      if (!error && Array.isArray(data)) return { data };
      if (error || data !== null) break;
    } catch {
      break;
    }
  }
  return { error: "unconfirmed_adjustment_write" };
}

var VALID_MODES = ["override", "pause", "delta"];
export async function bulkSetAdjustments(supabase, calls, assumptions2) {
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
    plan.push({ call, row: { assumption_key: key, mode, value, start_month: start, end_month: end, reason: a.reason ? String(a.reason) : null } });
  }
  if (plan.length === 0) return { outputs: out };
  const { data, error } = await executeAdjustmentOperation(supabase, plan.map(({ row }) => row));
  if (!data) return { outputs: out, error };

  for (const p of plan) {
    const current = data.filter((row) => row.assumption_key === p.row.assumption_key)
      .map((row) => ({
        mode: row.mode,
        value: row.value,
        from: String(row.start_month).slice(0, 7),
        to: String(row.end_month).slice(0, 7),
      }));
    out.set(p.call, {
      output: {
        success: true,
        assumption_key: p.row.assumption_key,
        mode: p.row.mode,
        value: p.row.value,
        start_month: p.row.start_month,
        end_month: p.row.end_month,
        note: "Both months are inclusive. Repeat the exact range back to the user, and check this list covers every month the user asked for.",
        adjustments_now_on_item: current
      }
    });
  }
  return { outputs: out };
}
