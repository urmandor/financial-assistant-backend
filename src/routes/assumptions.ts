import { Hono } from "hono";
import { removeAssumption, upsertAssumption } from "../lib/assumptions";
import { removeEscalationRule, replaceEscalationRule } from "../lib/escalationRules";
import { resolveFundName } from "../lib/funds";
import { generateKey, listPlanItems, loadLinkedGoals, parseEscalationInput, parsePlanFields } from "../lib/planItems";
import { getSupabase } from "../lib/supabase";

var assumptions = new Hono();
var isUniqueViolation = (error) => error?.code === "23505";
async function readBody(c) {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}
async function itemByKey(supabase, key) {
  const listed = await listPlanItems(supabase);
  return listed.ok ? listed.value.find((i) => i.key === key) ?? null : null;
}
assumptions.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await listPlanItems(supabase);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ items: result.value });
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
assumptions.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await readBody(c);
    if (!body) return c.json({ error: "Body must be a JSON object" }, 400);
    const parsed = parsePlanFields(body, null);
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    if (parsed.value.fields.paid_from_bucket) {
      const fund = await resolveFundName(supabase, parsed.value.fields.paid_from_bucket);
      if (!fund.ok) return c.json({ error: fund.error }, fund.status);
      parsed.value.fields.paid_from_bucket = fund.value;
    }
    if (parsed.value.fields.into_bucket) {
      const fund = await resolveFundName(supabase, parsed.value.fields.into_bucket);
      if (!fund.ok) return c.json({ error: fund.error }, fund.status);
      parsed.value.fields.into_bucket = fund.value;
    }
    const { data: keyRows, error: keyError } = await supabase.from("assumptions").select("key");
    if (keyError) {
      console.error("Assumption keys error:", keyError);
      return c.json({ error: "Failed to save plan item" }, 500);
    }
    const taken = new Set((keyRows ?? []).map((r) => r.key));
    let key = parsed.value.key;
    if (key) {
      if (taken.has(key)) return c.json({ error: `A plan item with key '${key}' already exists` }, 409);
    } else {
      key = generateKey(parsed.value.fields.label, taken);
    }
    const { error } = await upsertAssumption(supabase, { key, ...parsed.value.fields, ...userId ? { user_id: userId } : {} });
    if (error) {
      console.error("Assumption create error:", error);
      if (error.message?.includes("alter-")) return c.json({ error: error.message }, 400);
      if (isUniqueViolation(error)) return c.json({ error: `A plan item with key '${key}' already exists` }, 409);
      return c.json({ error: "Failed to save plan item" }, 500);
    }
    return c.json({ success: true, key, item: await itemByKey(supabase, key) }, 201);
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
assumptions.patch("/:key", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const key = c.req.param("key");
    const body = await readBody(c);
    if (!body) return c.json({ error: "Body must be a JSON object" }, 400);
    const { data: existing, error: readError } = await supabase.from("assumptions").select("*").eq("key", key).maybeSingle();
    if (readError) {
      console.error("Assumption read error:", readError);
      return c.json({ error: "Failed to read plan item" }, 500);
    }
    if (!existing) return c.json({ error: `No plan item with key '${key}'` }, 404);
    if (body.key !== void 0 && body.key !== key) return c.json({ error: "A plan item key cannot be changed" }, 400);
    const parsed = parsePlanFields(body, {
      assumption_type: existing.assumption_type ?? "cost",
      recurrence: existing.recurrence === "yearly" ? "yearly" : "monthly",
      repeat_every_months: existing.repeat_every_months ?? null,
      paid_from_bucket: existing.paid_from_bucket ?? null,
      into_bucket: existing.into_bucket ?? null,
      is_recurring: existing.is_recurring !== false,
      start_month: existing.start_month ?? null,
      end_month: existing.end_month ?? null
    });
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    if (Object.keys(parsed.value.fields).length === 0) return c.json({ error: "Nothing to update" }, 400);
    if (parsed.value.fields.paid_from_bucket) {
      const fund = await resolveFundName(supabase, parsed.value.fields.paid_from_bucket);
      if (!fund.ok) return c.json({ error: fund.error }, fund.status);
      parsed.value.fields.paid_from_bucket = fund.value;
    }
    if (parsed.value.fields.into_bucket) {
      const fund = await resolveFundName(supabase, parsed.value.fields.into_bucket);
      if (!fund.ok) return c.json({ error: fund.error }, fund.status);
      parsed.value.fields.into_bucket = fund.value;
    }
    const { error } = await upsertAssumption(supabase, { key, ...parsed.value.fields, ...userId ? { user_id: userId } : {} });
    if (error) {
      console.error("Assumption update error:", error);
      if (error.message?.includes("alter-")) return c.json({ error: error.message }, 400);
      return c.json({ error: "Failed to save plan item" }, 500);
    }
    return c.json({ success: true, key, item: await itemByKey(supabase, key) });
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
assumptions.delete("/:key", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const key = c.req.param("key");
    const { data: existing, error: readError } = await supabase.from("assumptions").select("key, label").eq("key", key).maybeSingle();
    if (readError) {
      console.error("Assumption read error:", readError);
      return c.json({ error: "Failed to read plan item" }, 500);
    }
    if (!existing) return c.json({ error: `No plan item with key '${key}'` }, 404);
    const [rules2, adjustments, goals2] = await Promise.all([
      supabase.from("escalation_rules").select("*", { count: "exact", head: true }).eq("assumption_key", key),
      supabase.from("adjustments").select("*", { count: "exact", head: true }).eq("assumption_key", key),
      loadLinkedGoals(supabase)
    ]);
    const { error } = await removeAssumption(supabase, key);
    if (error) {
      console.error("Assumption delete error:", error);
      return c.json({ error: "Failed to delete plan item" }, 500);
    }
    return c.json({
      success: true,
      removed: {
        key,
        label: existing.label,
        escalation_rules: rules2.count ?? 0,
        adjustments: adjustments.count ?? 0,
        unlinked_goals: goals2.get(key) ?? []
      }
    });
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
assumptions.put("/:key/escalation", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const key = c.req.param("key");
    const body = await readBody(c);
    if (!body) return c.json({ error: "Body must be a JSON object" }, 400);
    const parsed = parseEscalationInput(body);
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    const { data: existing, error: readError } = await supabase.from("assumptions").select("key").eq("key", key).maybeSingle();
    if (readError) {
      console.error("Assumption read error:", readError);
      return c.json({ error: "Failed to read plan item" }, 500);
    }
    if (!existing) return c.json({ error: `No plan item with key '${key}'` }, 404);
    const { data, error } = await replaceEscalationRule(supabase, { assumption_key: key, ...parsed.value }, userId);
    if (error) {
      console.error("Escalation replace error:", error);
      return c.json({ error: "Failed to save the yearly raise" }, 500);
    }
    return c.json({ success: true, escalation: data });
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
assumptions.delete("/:key/escalation", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const key = c.req.param("key");
    const { data: existing, error: readError } = await supabase.from("assumptions").select("key").eq("key", key).maybeSingle();
    if (readError) {
      console.error("Assumption read error:", readError);
      return c.json({ error: "Failed to read plan item" }, 500);
    }
    if (!existing) return c.json({ error: `No plan item with key '${key}'` }, 404);
    const { count } = await supabase.from("escalation_rules").select("*", { count: "exact", head: true }).eq("assumption_key", key);
    const { error } = await removeEscalationRule(supabase, key);
    if (error) {
      console.error("Escalation delete error:", error);
      return c.json({ error: "Failed to remove the yearly raise" }, 500);
    }
    return c.json({ success: true, removed: count ?? 0 });
  } catch (err) {
    console.error("Assumptions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default assumptions;
