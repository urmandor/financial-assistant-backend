import { isMissingColumnError, ruleCategoryError } from "./kinds";
import { pickCategory, pickRule, textMatchesPattern } from "./rules";

var PAGE = 1e3;
export async function fetchAllTransactions(supabase) {
  const all = [];
  let kindFilter = true;
  for (let from = 0; ; from += PAGE) {
    const page = () => {
      const q = supabase.from("transactions").select("id, merchant, merchant_raw, category").order("id").range(from, from + PAGE - 1);
      return kindFilter ? q.eq("kind", "expense") : q;
    };
    let { data, error } = await page();
    if (error && kindFilter && isMissingColumnError(error)) {
      kindFilter = false;
      ({ data, error } = await page());
    }
    if (error) return { data: [], error };
    all.push(...data ?? []);
    if (!data || data.length < PAGE) break;
  }
  return { data: all, error: null };
}
export function computeMatchCounts(rules2, txns) {
  const counts = new Map(rules2.map((r) => [r.id, 0]));
  for (const t of txns) {
    const winner = pickRule(rules2, t.merchant, t.merchant_raw);
    if (winner) counts.set(winner.id, (counts.get(winner.id) ?? 0) + 1);
  }
  return counts;
}
function isUncategorized(category) {
  const c = (category ?? "").trim().toLowerCase();
  return c === "" || c === "uncategorized";
}
export function planApply(rules2, txns, scope) {
  const plan = { matched: 0, changed: 0, samples: [], updatesByCategory: new Map() };
  for (const t of txns) {
    if (scope === "uncategorized" && !isUncategorized(t.category)) continue;
    const target = pickCategory(rules2, t.merchant, t.merchant_raw);
    if (target === null) continue;
    plan.matched++;
    const from = t.category ?? "";
    if (from === target) continue;
    plan.changed++;
    if (plan.samples.length < 10) plan.samples.push({ id: t.id, merchant: t.merchant, from: from || "Uncategorized", to: target });
    const ids = plan.updatesByCategory.get(target) ?? [];
    ids.push(t.id);
    plan.updatesByCategory.set(target, ids);
  }
  return plan;
}
export async function executeApply(supabase, plan) {
  const CHUNK = 200;
  for (const [category, ids] of plan.updatesByCategory) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { error } = await supabase.from("transactions").update({ category }).in("id", ids.slice(i, i + CHUNK));
      if (error) return { error };
    }
  }
  if (plan.personIds && plan.person !== void 0) {
    for (let i = 0; i < plan.personIds.length; i += CHUNK) {
      const { error } = await supabase.from("transactions").update({ person: plan.person }).in("id", plan.personIds.slice(i, i + CHUNK));
      if (error) return { error };
    }
  }
  return { error: null };
}
export const MAX_PATTERN_LEN = 80;
export const MAX_CATEGORY_LEN = 60;
export function validateRuleInput(patternIn, categoryIn) {
  const pattern = typeof patternIn === "string" ? patternIn.trim().toLowerCase() : "";
  const category = typeof categoryIn === "string" ? categoryIn.trim() : "";
  if (pattern.length < 1 || pattern.length > MAX_PATTERN_LEN) {
    return { ok: false, error: `merchant_pattern must be 1 to ${MAX_PATTERN_LEN} characters` };
  }
  if (category.length < 1 || category.length > MAX_CATEGORY_LEN) {
    return { ok: false, error: `category must be 1 to ${MAX_CATEGORY_LEN} characters` };
  }
  const kindError = ruleCategoryError(category);
  if (kindError) return { ok: false, error: kindError };
  return { ok: true, rule: { merchant_pattern: pattern, category } };
}
export function planApplyOnly(only, txns, scope) {
  const plan = { matched: 0, changed: 0, samples: [], updatesByCategory: new Map() };
  const target = only.category;
  for (const t of txns) {
    if (!textMatchesPattern(only.merchant_pattern, t.merchant, t.merchant_raw)) continue;
    plan.matched++;
    if (scope === "uncategorized" && !isUncategorized(t.category)) continue;
    if (only.person !== void 0) {
      plan.person = only.person;
      (plan.personIds ??= []).push(t.id);
    }
    const from = t.category ?? "";
    if (from === target) continue;
    plan.changed++;
    if (plan.samples.length < 10) plan.samples.push({ id: t.id, merchant: t.merchant, from: from || "Uncategorized", to: target });
    const ids = plan.updatesByCategory.get(target) ?? [];
    ids.push(t.id);
    plan.updatesByCategory.set(target, ids);
  }
  return plan;
}
export async function applyOnlyRule(supabase, only, scope, dryRun) {
  const txns = await fetchAllTransactions(supabase);
  if (txns.error) return { plan: null, error: txns.error };
  const plan = planApplyOnly(only, txns.data, scope);
  if (!dryRun) {
    const { error } = await executeApply(supabase, plan);
    if (error) return { plan: null, error };
  }
  return { plan, error: null };
}
export async function upsertRuleByPattern(supabase, pattern, category, userId) {
  const { data: existing, error: listError } = await supabase.from("rules").select("*");
  if (listError) return { rule: null, created: false, error: listError };
  const found = (existing ?? []).find((r) => r.merchant_pattern.trim().toLowerCase() === pattern);
  if (found) {
    if (found.category === category) return { rule: found, created: false, error: null };
    const { data: data2, error: error2 } = await supabase.from("rules").update({ category }).eq("id", found.id).select().single();
    return { rule: data2 ?? null, created: false, error: error2 };
  }
  const { data, error } = await supabase.from("rules").insert({ merchant_pattern: pattern, category, ...userId ? { user_id: userId } : {} }).select().single();
  return { rule: data ?? null, created: true, error };
}
export async function deleteRuleByPattern(supabase, pattern) {
  const { data: existing, error: listError } = await supabase.from("rules").select("*");
  if (listError) return { deleted: null, error: listError };
  const found = (existing ?? []).find((r) => r.merchant_pattern.trim().toLowerCase() === pattern);
  if (!found) return { deleted: null, error: null };
  const { error } = await supabase.from("rules").delete().eq("id", found.id);
  return { deleted: error ? null : found, error };
}
