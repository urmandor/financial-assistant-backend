import { Hono } from "hono";
import { karachiMonthStart } from "../lib/months";
import { runProjection } from "../lib/projection";
import { getSupabase } from "../lib/supabase";

var projections = new Hono();
projections.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const requested = Number(c.req.query("months") ?? "24");
    const months = Number.isFinite(requested) ? Math.min(120, Math.max(1, Math.round(requested))) : 24;
    const start = c.req.query("start") ?? karachiMonthStart(new Date());
    const result = await runProjection(supabase, { months, startMonth: start });
    return c.json(result);
  } catch (err) {
    console.error("Projections error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default projections;
