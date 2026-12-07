export async function upsertEscalationRule(supabase, { assumption_key, escalation_pct, trigger_month, start_month }, userId) {
  return supabase.from("escalation_rules").insert({
    assumption_key,
    escalation_pct,
    trigger_month,
    start_month: start_month ?? null,
    ...userId ? { user_id: userId } : {}
  }).select().single();
}
export async function removeEscalationRule(supabase, assumptionKey) {
  return supabase.from("escalation_rules").delete().eq("assumption_key", assumptionKey);
}
export async function replaceEscalationRule(supabase, input, userId) {
  const { data: previous, error: readError } = await supabase.from("escalation_rules").select("*").eq("assumption_key", input.assumption_key);
  if (readError) return { data: null, error: readError };
  const { error: deleteError } = await removeEscalationRule(supabase, input.assumption_key);
  if (deleteError) return { data: null, error: deleteError };
  const inserted = await upsertEscalationRule(supabase, input, userId);
  if (inserted.error && previous && previous.length > 0) {
    await supabase.from("escalation_rules").insert(
      previous.map(({ assumption_key, escalation_pct, trigger_month, start_month, user_id }) => ({
        assumption_key,
        escalation_pct,
        trigger_month,
        start_month,
        ...user_id || userId ? { user_id: user_id ?? userId } : {}
      }))
    );
  }
  return inserted;
}
