export async function listBuckets(supabase) {
  return supabase.from("buckets").select("*").order("name");
}
export async function listBucketTransactions(supabase, bucketId, limit = 10) {
  return supabase.from("bucket_transactions").select("*").eq("bucket_id", bucketId).order("date", { ascending: false }).limit(limit);
}
export async function createBucket(supabase, { name, description, monthly_contribution, user_id }) {
  return supabase.from("buckets").insert({
    name,
    description: description ?? null,
    monthly_contribution: monthly_contribution ?? 0,
    ...user_id ? { user_id } : {}
  }).select().single();
}
async function applyBucketDelta(supabase, { name, amount, reason, date }, type) {
  const { data: bucket, error: fetchError } = await supabase.from("buckets").select("*").eq("name", name).single();
  if (fetchError || !bucket) {
    return { data: null, error: fetchError ?? new Error(`Bucket "${name}" not found`) };
  }
  const delta = type === "contribution" ? amount : -amount;
  const newBalance = Number(bucket.current_balance) + delta;
  const { error: txError } = await supabase.from("bucket_transactions").insert({
    bucket_id: bucket.id,
    amount,
    type,
    reason: reason ?? null,
    date: date ?? (new Date()).toISOString().split("T")[0],
    ...bucket.user_id ? { user_id: bucket.user_id } : {}
  });
  if (txError) {
    return { data: null, error: txError };
  }
  const { data: updatedBucket, error: updateError } = await supabase.from("buckets").update({ current_balance: newBalance }).eq("id", bucket.id).select().single();
  return { data: updatedBucket, error: updateError };
}
export async function contributeToBucket(supabase, input) {
  return applyBucketDelta(supabase, input, "contribution");
}
export async function drawFromBucket(supabase, input) {
  return applyBucketDelta(supabase, input, "draw");
}
export async function setBucketBalance(supabase, { name, balance, reason, date }) {
  const { data: bucket, error: fetchError } = await supabase.from("buckets").select("*").eq("name", name).single();
  if (fetchError || !bucket) {
    return { data: null, error: fetchError ?? new Error(`Bucket "${name}" not found`) };
  }
  const previousBalance = Number(bucket.current_balance);
  const delta = Math.round((balance - previousBalance) * 100) / 100;
  if (delta === 0) {
    return { data: { bucket, previous_balance: previousBalance, delta: 0 }, error: null };
  }
  const { error: txError } = await supabase.from("bucket_transactions").insert({
    bucket_id: bucket.id,
    amount: Math.abs(delta),
    type: delta > 0 ? "contribution" : "draw",
    reason: reason ? `Balance correction - ${reason}` : "Balance correction",
    date: date ?? (new Date()).toISOString().split("T")[0],
    ...bucket.user_id ? { user_id: bucket.user_id } : {}
  });
  if (txError) {
    return { data: null, error: txError };
  }
  const { data: updatedBucket, error: updateError } = await supabase.from("buckets").update({ current_balance: balance }).eq("id", bucket.id).select().single();
  if (updateError || !updatedBucket) {
    return { data: null, error: updateError ?? new Error("Failed to update bucket balance") };
  }
  return { data: { bucket: updatedBucket, previous_balance: previousBalance, delta }, error: null };
}
