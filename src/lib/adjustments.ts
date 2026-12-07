export async function removeAdjustment(supabase, assumptionKey) {
  return supabase.from("adjustments").delete().eq("assumption_key", assumptionKey);
}
