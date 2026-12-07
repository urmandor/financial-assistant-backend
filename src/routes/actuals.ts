import { Hono } from "hono";
import { getActualVsBudget } from "../lib/actuals";
import { isValidMonthStart, karachiMonthStart } from "../lib/months";
import { getSupabase } from "../lib/supabase";

var actuals = new Hono();
actuals.get("/", async (c) => {
  try {
    const now = new Date();
    const month = c.req.query("month") ?? karachiMonthStart(now);
    if (!isValidMonthStart(month)) {
      return c.json({ error: "month must be in YYYY-MM-01 format" }, 400);
    }
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await getActualVsBudget(supabase, month, now);
    return c.json(result);
  } catch (err) {
    console.error("Actuals error:", err);
    return c.json({ error: "Failed to compute actual vs budget" }, 500);
  }
});
export default actuals;
