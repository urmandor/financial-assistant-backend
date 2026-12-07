var MAX_DELETE_ROWS = 25;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function escapeLike2(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
export async function findTransactions(supabase, { id, merchant, amount, date }) {
  const cleanId = id ? String(id).trim() : "";
  const cleanMerchant = merchant ? String(merchant).trim() : "";
  const hasAmount = amount !== void 0 && amount !== null && !Number.isNaN(Number(amount));
  const cleanDate = date ? String(date).trim() : "";
  const useId = UUID_RE.test(cleanId);
  if (!useId && !cleanMerchant && !hasAmount && !cleanDate) {
    return { data: null, error: new Error("Specify a transaction id, or at least one of merchant, amount or date") };
  }
  let query = supabase.from("transactions").select("*");
  if (useId) {
    query = query.eq("id", cleanId);
  } else {
    if (cleanMerchant) query = query.ilike("merchant", `%${escapeLike2(cleanMerchant)}%`);
    if (hasAmount) query = query.eq("amount", Number(amount));
    if (cleanDate) query = query.eq("date", cleanDate);
  }
  const { data, error } = await query.order("date", { ascending: false }).order("created_at", { ascending: false }).limit(MAX_DELETE_ROWS + 1);
  if (error) return { data: null, error: new Error(error.message) };
  return { data: data ?? [], error: null };
}
function sameDuplicate(a, b) {
  return String(a.merchant).trim().toLowerCase() === String(b.merchant).trim().toLowerCase() && Number(a.amount) === Number(b.amount) && a.date === b.date;
}
export function planDelete(matches, { keepOne }) {
  if (matches.length === 0) return { action: "none" };
  if (matches.length > MAX_DELETE_ROWS) return { action: "too_many" };
  if (matches.length === 1) return { action: "delete", rows: matches };
  if (keepOne && matches.every((row) => sameDuplicate(row, matches[0]))) {
    const sorted = [...matches].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    return { action: "delete", rows: sorted.slice(1) };
  }
  return { action: "clarify", rows: matches };
}
export async function deleteTransactions(supabase, rows2, userId) {
  if (rows2.length === 0) return { data: [], error: null };
  const batchId = crypto.randomUUID();
  const { error: auditError } = await supabase.from("deleted_transactions").insert(rows2.map((row) => ({
    user_id: row.user_id || userId,
    batch_id: batchId,
    original: row
  })));
  if (auditError) return { data: null, error: new Error(auditError.message) };
  const { error: deleteError } = await supabase.from("transactions").delete().in("id", rows2.map((row) => row.id));
  if (deleteError) return { data: null, error: new Error(deleteError.message) };
  return { data: rows2, error: null };
}
export async function undoLastDelete(supabase, userId) {
  let query = supabase.from("deleted_transactions").select("batch_id").is("restored_at", null);
  if (userId) query = query.eq("user_id", userId);
  const { data: latest, error: latestError } = await query.order("deleted_at", { ascending: false }).limit(1);
  if (latestError) return { data: null, error: new Error(latestError.message) };
  if (!latest || latest.length === 0) {
    return { data: null, error: new Error("There is no deleted transaction to undo") };
  }
  const { data: auditRows, error: auditError } = await supabase.from("deleted_transactions").select("*").eq("batch_id", latest[0].batch_id).is("restored_at", null);
  if (auditError) return { data: null, error: new Error(auditError.message) };
  const audit = auditRows ?? [];
  const originals = audit.map((a) => a.original);
  const { data: existing, error: existingError } = await supabase.from("transactions").select("id").in("id", originals.map((o) => o.id));
  if (existingError) return { data: null, error: new Error(existingError.message) };
  const existingIds = new Set((existing ?? []).map((r) => r.id));
  const toRestore = originals.filter((o) => !existingIds.has(o.id));
  const skipped = originals.filter((o) => existingIds.has(o.id));
  if (toRestore.length > 0) {
    const { error: insertError } = await supabase.from("transactions").insert(toRestore);
    if (insertError) return { data: null, error: new Error(insertError.message) };
  }
  const { error: markError } = await supabase.from("deleted_transactions").update({ restored_at: (new Date()).toISOString() }).in("id", audit.map((a) => a.id));
  if (markError) return { data: null, error: new Error(markError.message) };
  return { data: { restored: toRestore, skipped }, error: null };
}
export async function updateTransaction(supabase, id, changes) {
  const patch = {};
  for (const key of ["merchant", "amount", "category", "date", "notes", "kind", "account_id", "counterparty_account_id", "person"]) {
    if (changes[key] !== void 0) patch[key] = changes[key];
  }
  if (Object.keys(patch).length === 0) {
    return { data: null, error: new Error("No changes provided") };
  }
  const { data: before, error: fetchError } = await supabase.from("transactions").select("*").eq("id", id).single();
  if (fetchError || !before) {
    return { data: null, error: new Error(fetchError?.message ?? "Transaction not found") };
  }
  const { data: after, error: updateError } = await supabase.from("transactions").update(patch).eq("id", id).select().single();
  if (updateError || !after) {
    return { data: null, error: new Error(updateError?.message ?? "Update failed") };
  }
  return { data: { before, after }, error: null };
}
