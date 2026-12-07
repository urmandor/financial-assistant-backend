import { Hono } from "hono";
import { ruleCategoryError } from "../lib/kinds";
import { PEOPLE_NEED_SQL, resolvePersonName } from "../lib/people";
import { applyOnlyRule, computeMatchCounts, executeApply, fetchAllTransactions, planApply, validateRuleInput } from "../lib/rulesAdmin";
import { getSupabase } from "../lib/supabase";

var rules = new Hono();
var DUPLICATE = { error: "A rule for that pattern already exists" };
function parseInput(body) {
  const pattern = typeof body.merchant_pattern === "string" ? body.merchant_pattern.trim().toLowerCase() : "";
  const category = typeof body.category === "string" ? body.category.trim() : "";
  return { pattern, category };
}
rules.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { data, error } = await supabase.from("rules").select("*").order("category").order("merchant_pattern");
    if (error) {
      console.error("Fetch rules error:", error);
      return c.json({ error: "Failed to fetch rules" }, 500);
    }
    const txns = await fetchAllTransactions(supabase);
    if (txns.error) {
      console.error("Fetch transactions error:", txns.error);
      return c.json({ error: "Failed to fetch transactions" }, 500);
    }
    const list = data ?? [];
    const counts = computeMatchCounts(list, txns.data);
    return c.json({ rules: list.map((r) => ({ ...r, match_count: counts.get(r.id) ?? 0 })) });
  } catch (err) {
    console.error("Rules error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
rules.post("/apply", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const body = await c.req.json().catch(() => ({}));
    if (body.scope !== void 0 && body.scope !== "all" && body.scope !== "uncategorized") {
      return c.json({ error: "scope must be 'uncategorized' or 'all'" }, 400);
    }
    const scope = body.scope === "all" ? "all" : "uncategorized";
    const dryRun = body.dry_run !== false;
    let only = null;
    if (body.only !== void 0 && body.only !== null) {
      const o = body.only;
      if (typeof o !== "object" || Array.isArray(o)) return c.json({ error: "only must be an object" }, 400);
      const checked = validateRuleInput(o.merchant_pattern, o.category);
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      only = checked.rule;
      if (o.person !== void 0) {
        const who = await resolvePersonName(supabase, o.person);
        if (!who.ok) return c.json({ error: who.error }, 400);
        only = { ...only, person: who.value };
      }
    }
    if (only) {
      const { plan: plan2, error } = await applyOnlyRule(supabase, only, scope, dryRun);
      if (error || !plan2) {
        console.error("Apply single rule error:", error);
        return c.json({ error: "Failed to apply rule" }, 500);
      }
      return c.json({ scope, dry_run: dryRun, matched: plan2.matched, changed: plan2.changed, samples: plan2.samples });
    }
    const { data: ruleData, error: ruleError } = await supabase.from("rules").select("*");
    if (ruleError) {
      console.error("Fetch rules error:", ruleError);
      return c.json({ error: "Failed to fetch rules" }, 500);
    }
    const txns = await fetchAllTransactions(supabase);
    if (txns.error) {
      console.error("Fetch transactions error:", txns.error);
      return c.json({ error: "Failed to fetch transactions" }, 500);
    }
    const plan = planApply(ruleData ?? [], txns.data, scope);
    if (!dryRun) {
      const { error } = await executeApply(supabase, plan);
      if (error) {
        console.error("Apply rules error:", error);
        return c.json({ error: "Failed to apply rules" }, 500);
      }
    }
    return c.json({ scope, dry_run: dryRun, matched: plan.matched, changed: plan.changed, samples: plan.samples });
  } catch (err) {
    console.error("Apply rules error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
rules.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const raw2 = await c.req.json();
    const { pattern, category } = parseInput(raw2);
    let person;
    if (raw2.person !== void 0) {
      const who = await resolvePersonName(supabase, raw2.person);
      if (!who.ok) return c.json({ error: who.error }, 400);
      person = who.value;
    }
    if (!pattern || !category) {
      return c.json({ error: "merchant_pattern and category are required" }, 400);
    }
    const kindError = ruleCategoryError(category);
    if (kindError) return c.json({ error: kindError }, 400);
    const { data: existing } = await supabase.from("rules").select("id, merchant_pattern");
    if ((existing ?? []).some((r) => r.merchant_pattern.trim().toLowerCase() === pattern)) {
      return c.json(DUPLICATE, 409);
    }
    const { data, error } = await supabase.from("rules").insert({ merchant_pattern: pattern, category, ...person ? { person } : {}, ...userId ? { user_id: userId } : {} }).select().single();
    if (error) {
      if (error.code === "23505") return c.json(DUPLICATE, 409);
      if (person && /person/i.test(error.message ?? "")) return c.json({ error: PEOPLE_NEED_SQL }, 400);
      console.error("Create rule error:", error);
      return c.json({ error: "Failed to create rule" }, 500);
    }
    return c.json({ success: true, rule: data });
  } catch (err) {
    console.error("Rules error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
rules.put("/:id", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const id = c.req.param("id");
    const raw2 = await c.req.json();
    const { pattern, category } = parseInput(raw2);
    let person;
    if (raw2.person !== void 0) {
      const who = await resolvePersonName(supabase, raw2.person);
      if (!who.ok) return c.json({ error: who.error }, 400);
      person = who.value;
    }
    if (!pattern || !category) {
      return c.json({ error: "merchant_pattern and category are required" }, 400);
    }
    const kindError = ruleCategoryError(category);
    if (kindError) return c.json({ error: kindError }, 400);
    const { data: existing } = await supabase.from("rules").select("id, merchant_pattern");
    if ((existing ?? []).some((r) => r.id !== id && r.merchant_pattern.trim().toLowerCase() === pattern)) {
      return c.json(DUPLICATE, 409);
    }
    const { data, error } = await supabase.from("rules").update({ merchant_pattern: pattern, category, ...person !== void 0 ? { person } : {} }).eq("id", id).select().maybeSingle();
    if (error) {
      if (error.code === "23505") return c.json(DUPLICATE, 409);
      if (person !== void 0 && /person/i.test(error.message ?? "")) return c.json({ error: PEOPLE_NEED_SQL }, 400);
      console.error("Update rule error:", error);
      return c.json({ error: "Failed to update rule" }, 500);
    }
    if (!data) return c.json({ error: "Rule not found" }, 404);
    return c.json({ success: true, rule: data });
  } catch (err) {
    console.error("Rules error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
rules.delete("/:id", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { error } = await supabase.from("rules").delete().eq("id", c.req.param("id"));
    if (error) {
      console.error("Delete rule error:", error);
      return c.json({ error: "Failed to delete rule" }, 500);
    }
    return c.json({ success: true });
  } catch (err) {
    console.error("Rules error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default rules;
