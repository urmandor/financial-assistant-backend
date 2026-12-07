import { Hono } from "hono";
import { deleteBudgetEntry, updateBudgetEntry, upsertBudget } from "../lib/budgets";
import { budgetCategoryError } from "../lib/kinds";
import { getSupabase } from "../lib/supabase";

var budgets = new Hono();
budgets.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    let query = supabase.from("budgets").select("*").order("category");
    if (userId) query = query.eq("user_id", userId);
    const { data, error } = await query;
    if (error) {
      console.error("Fetch budgets error:", error);
      return c.json({ error: "Failed to fetch budgets" }, 500);
    }
    return c.json({ budgets: data ?? [] });
  } catch (err) {
    console.error("Budgets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
budgets.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await c.req.json();
    const category = body.category?.trim();
    const monthlyLimit = Number(body.monthly_limit);
    if (!category || Number.isNaN(monthlyLimit)) {
      return c.json({ error: "category and monthly_limit are required" }, 400);
    }
    const kindError = budgetCategoryError(category);
    if (kindError) return c.json({ error: kindError }, 400);
    const { data, error } = await upsertBudget(supabase, category, monthlyLimit, userId);
    if (error) {
      console.error("Upsert budget error:", error);
      return c.json({ error: "Failed to save budget" }, 500);
    }
    return c.json({ success: true, budget: data });
  } catch (err) {
    console.error("Budgets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
budgets.patch("/:category", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Body must be a JSON object" }, 400);
    }
    const result = await updateBudgetEntry(supabase, c.req.param("category"), body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ success: true, budget: result.value });
  } catch (err) {
    console.error("Budgets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
budgets.delete("/:category", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await deleteBudgetEntry(supabase, c.req.param("category"));
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({
      success: true,
      deleted: result.value,
      note: "Only the monthly limit was removed; transactions and rules are unchanged."
    });
  } catch (err) {
    console.error("Budgets error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default budgets;
