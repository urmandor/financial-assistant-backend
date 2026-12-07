import { Hono } from "hono";
import { getSupabase } from "../lib/supabase";

var dataExport = new Hono();

dataExport.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");

    if (!userId) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const [
      txRes,
      catRes,
      accRes,
      budRes,
      goalRes,
      ruleRes,
      assumpRes,
      buckRes,
    ] = await Promise.all([
      supabase.from("transactions").select("*").order("date", { ascending: false }),
      supabase.from("categories").select("*"),
      supabase.from("accounts").select("*"),
      supabase.from("budgets").select("*"),
      supabase.from("goals").select("*"),
      supabase.from("rules").select("*"),
      supabase.from("assumptions").select("*"),
      supabase.from("buckets").select("*"),
    ]);

    return c.json({
      exported_at: new Date().toISOString(),
      user_id: userId,
      transactions: txRes.data ?? [],
      categories: catRes.data ?? [],
      accounts: accRes.data ?? [],
      budgets: budRes.data ?? [],
      goals: goalRes.data ?? [],
      rules: ruleRes.data ?? [],
      assumptions: assumpRes.data ?? [],
      buckets: buckRes.data ?? [],
    });
  } catch (err) {
    console.error("Export error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default dataExport;
