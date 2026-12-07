var normName2 = (v) => v.trim().toLowerCase();
export async function deleteBucketByName(supabase, name, confirm) {
  const { data: buckets2, error: bucketsError } = await supabase.from("buckets").select("*");
  if (bucketsError) return { ok: false, status: 500, error: "Failed to read funds" };
  const bucket = (buckets2 ?? []).find(
    (b) => normName2(b.name) === normName2(name)
  );
  if (!bucket) return { ok: false, status: 404, error: `No fund called '${name.trim()}'` };
  const [assumptions2, goals2] = await Promise.all([
    supabase.from("assumptions").select("*"),
    supabase.from("goals").select("name, bucket_name").eq("bucket_name", bucket.name)
  ]);
  if (assumptions2.error || goals2.error) return { ok: false, status: 500, error: "Failed to read what is linked to the fund" };
  const rows2 = assumptions2.data ?? [];
  const paying = rows2.filter((a) => a.paid_from_bucket && normName2(a.paid_from_bucket) === normName2(bucket.name));
  const saving = rows2.filter((a) => a.into_bucket && normName2(a.into_bucket) === normName2(bucket.name));
  const linkedGoals = (goals2.data ?? []).map((g) => g.name);
  const balance = Number(bucket.current_balance ?? 0);
  const summary = {
    name: bucket.name,
    balance,
    paying_items: paying.map((a) => ({ key: a.key, label: a.label })),
    saving_items: saving.map((a) => ({ key: a.key, label: a.label })),
    goals: linkedGoals,
    note: "Expenses paid from this fund go back to being paid from cash. Savings into it become plain monthly costs (still cash out, no longer going into a fund). The fund balance and its history are lost. No plan item or goal is deleted."
  };
  const needsConfirm = paying.length > 0 || saving.length > 0 || linkedGoals.length > 0 || balance !== 0;
  if (needsConfirm && !confirm) {
    return { ok: false, status: 409, error: `'${bucket.name}' is in use; confirm to delete it`, summary };
  }
  if (paying.length > 0) {
    const { error } = await supabase.from("assumptions").update({ paid_from_bucket: null }).in("key", paying.map((a) => a.key));
    if (error) return { ok: false, status: 500, error: "Failed to unlink expenses from the fund" };
  }
  if (saving.length > 0) {
    const { error } = await supabase.from("assumptions").update({ into_bucket: null }).in("key", saving.map((a) => a.key));
    if (error) return { ok: false, status: 500, error: "Failed to unlink savings from the fund" };
  }
  if (linkedGoals.length > 0) {
    const { error } = await supabase.from("goals").update({ bucket_name: null }).eq("bucket_name", bucket.name);
    if (error) return { ok: false, status: 500, error: "Failed to unlink goals from the fund" };
  }
  const { error: deleteError } = await supabase.from("buckets").delete().eq("id", bucket.id);
  if (deleteError) return { ok: false, status: 500, error: "Failed to delete the fund" };
  return { ok: true, value: { ...summary, deleted: true } };
}
