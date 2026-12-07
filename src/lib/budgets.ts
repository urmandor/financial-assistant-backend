import { DEFAULT_EXPENSE_CATEGORY, budgetCategoryError } from "./kinds";
import { MAX_CATEGORY_LEN } from "./rulesAdmin";

export const MAX_MONTHLY_BUDGET = 1e9;
export async function upsertBudget(supabase, category, monthlyLimit, userId) {
  const payload = { category, monthly_limit: monthlyLimit, ...userId ? { user_id: userId } : {} };
  return supabase.from("budgets").upsert(payload, { onConflict: "user_id,category" }).select().single();
}
var norm3 = (v) => v.trim().toLowerCase();
async function findBudget(supabase, category) {
  const { data, error } = await supabase.from("budgets").select("*");
  if (error) {
    console.error("Budget lookup error:", error);
    return { ok: false, status: 500, error: "Failed to read budgets" };
  }
  const all = data ?? [];
  return { ok: true, value: { row: all.find((b) => norm3(b.category) === norm3(category)) ?? null, all } };
}
export async function updateBudgetEntry(supabase, category, patch) {
  const hasName = patch.new_category !== void 0;
  const hasLimit = patch.monthly_limit !== void 0;
  if (!hasName && !hasLimit) return { ok: false, status: 400, error: "Provide new_category and/or monthly_limit" };
  const update = {};
  let newName = null;
  if (hasName) {
    if (typeof patch.new_category !== "string") return { ok: false, status: 400, error: "new_category must be text" };
    newName = patch.new_category.trim();
    if (newName.length < 1 || newName.length > MAX_CATEGORY_LEN) {
      return { ok: false, status: 400, error: `new_category must be 1 to ${MAX_CATEGORY_LEN} characters` };
    }
    if (norm3(newName) === norm3(DEFAULT_EXPENSE_CATEGORY)) {
      return { ok: false, status: 400, error: `'${DEFAULT_EXPENSE_CATEGORY}' cannot have a budget` };
    }
    const kindError = budgetCategoryError(newName);
    if (kindError) return { ok: false, status: 400, error: kindError };
    update.category = newName;
  }
  if (hasLimit) {
    const n = typeof patch.monthly_limit === "number" || typeof patch.monthly_limit === "string" ? Number(patch.monthly_limit) : NaN;
    if (patch.monthly_limit === "" || !Number.isFinite(n) || n <= 0 || n >= MAX_MONTHLY_BUDGET) {
      return { ok: false, status: 400, error: `monthly_limit must be a number greater than 0 and below ${MAX_MONTHLY_BUDGET}` };
    }
    update.monthly_limit = n;
  }
  const found = await findBudget(supabase, category);
  if (!found.ok) return found;
  const { row, all } = found.value;
  if (!row) return { ok: false, status: 404, error: `No budget for '${category.trim()}'` };
  if (newName !== null && all.some((b) => b.id !== row.id && norm3(b.category) === norm3(newName))) {
    return { ok: false, status: 409, error: `A budget for '${newName}' already exists` };
  }
  const { data, error } = await supabase.from("budgets").update(update).eq("id", row.id).select().single();
  if (error || !data) {
    console.error("Budget update error:", error);
    return { ok: false, status: 500, error: "Failed to update budget" };
  }
  return { ok: true, value: data };
}
export async function deleteBudgetEntry(supabase, category) {
  const found = await findBudget(supabase, category);
  if (!found.ok) return found;
  const { row } = found.value;
  if (!row) return { ok: false, status: 404, error: `No budget for '${category.trim()}'` };
  const { error } = await supabase.from("budgets").delete().eq("id", row.id);
  if (error) {
    console.error("Budget delete error:", error);
    return { ok: false, status: 500, error: "Failed to delete budget" };
  }
  return { ok: true, value: row };
}
