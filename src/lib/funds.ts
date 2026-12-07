var norm6 = (v) => v.trim().toLowerCase();
export async function resolveFundName(supabase, name) {
  const { data, error } = await supabase.from("buckets").select("name");
  if (error) return { ok: false, status: 500, error: "Failed to read funds" };
  const rows2 = data ?? [];
  const found = rows2.find((b) => norm6(b.name) === norm6(name));
  if (!found) {
    const known = rows2.map((b) => b.name).join(", ");
    return { ok: false, status: 400, error: `No fund called '${name.trim()}'${known ? ` (funds: ${known})` : ""}` };
  }
  return { ok: true, value: found.name };
}
