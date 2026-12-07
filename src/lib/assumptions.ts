import { isMissingColumnError } from "./kinds";

async function upsertAssumptionRaw(supabase, input, knownExists) {
  const { key, label: label2, value, category, assumption_type, is_recurring, start_month, end_month, spend_categories, paid_from_bucket, recurrence, into_bucket, repeat_every_months } = input;
  const { data: existing, error: fetchError } = knownExists === void 0 ? await supabase.from("assumptions").select("key").eq("key", key).maybeSingle() : { data: knownExists ? { key } : null, error: null };
  if (fetchError) {
    return { data: null, error: fetchError };
  }
  const provided = {};
  if (label2 !== void 0) provided.label = label2;
  if (value !== void 0) provided.value = value;
  if (category !== void 0) provided.category = category;
  if (assumption_type !== void 0) provided.assumption_type = assumption_type;
  if (is_recurring !== void 0) provided.is_recurring = is_recurring;
  if (start_month !== void 0) provided.start_month = start_month;
  if (end_month !== void 0) provided.end_month = end_month;
  if (spend_categories !== void 0) provided.spend_categories = spend_categories;
  if (paid_from_bucket !== void 0) provided.paid_from_bucket = paid_from_bucket;
  if (recurrence !== void 0) provided.recurrence = recurrence;
  if (repeat_every_months !== void 0) provided.repeat_every_months = repeat_every_months;
  if (into_bucket !== void 0) provided.into_bucket = into_bucket;
  if (existing) {
    if (Object.keys(provided).length === 0) {
      return supabase.from("assumptions").select().eq("key", key).single();
    }
    return supabase.from("assumptions").update(provided).eq("key", key).select().single();
  }
  if (label2 === void 0 || value === void 0) {
    return { data: null, error: new Error(`"${key}" is new, so it needs both a label and a value`) };
  }
  return supabase.from("assumptions").insert({
    ...input.user_id ? { user_id: input.user_id } : {},
    key,
    label: label2,
    value,
    category: category ?? "General",
    assumption_type: assumption_type ?? "cost",
    is_recurring: is_recurring ?? true,
    start_month: start_month ?? null,
    end_month: end_month ?? null,
    ...spend_categories !== void 0 ? { spend_categories } : {},
    ...paid_from_bucket !== void 0 ? { paid_from_bucket } : {},
    ...recurrence !== void 0 ? { recurrence } : {},
    ...repeat_every_months !== void 0 ? { repeat_every_months } : {},
    ...into_bucket !== void 0 ? { into_bucket } : {}
  }).select().single();
}
export async function upsertAssumption(supabase, input, knownExists) {
  const result = await upsertAssumptionRaw(supabase, input, knownExists);
  if (result.error && input.repeat_every_months !== void 0 && isMissingColumnError(result.error)) {
    return { data: null, error: new Error("Repeating every N months needs database/alter-assumptions-repeat-every.sql to be run first") };
  }
  if (result.error && input.into_bucket !== void 0 && isMissingColumnError(result.error)) {
    return { data: null, error: new Error("Savings into a fund need database/alter-fund-savings.sql to be run first") };
  }
  if (result.error && input.recurrence !== void 0 && isMissingColumnError(result.error)) {
    return { data: null, error: new Error("Yearly items need database/alter-assumptions-recurrence.sql to be run first") };
  }
  if (result.error && input.paid_from_bucket !== void 0 && isMissingColumnError(result.error)) {
    return { data: null, error: new Error("Paying from a fund needs database/alter-funds-pay-for.sql to be run first") };
  }
  if (result.error && input.spend_categories !== void 0 && isMissingColumnError(result.error)) {
    return {
      data: null,
      error: new Error("Covering several spending categories needs database/alter-assumptions-spend-categories.sql to be run first")
    };
  }
  return result;
}
export async function removeAssumption(supabase, key) {
  return supabase.from("assumptions").delete().eq("key", key);
}
