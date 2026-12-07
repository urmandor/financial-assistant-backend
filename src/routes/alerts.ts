import { Hono } from "hono";
import { alertContextFromData, countAlerts, dismissAlert, evaluateAlerts, listAlerts, syncAlerts } from "../lib/alerts";
import { loadInsightsData } from "../lib/insightsData";
import { getSupabase } from "../lib/supabase";

var alerts = new Hono();
var UUID_RE2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
alerts.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const now = new Date();
    const includeDismissed = c.req.query("include") === "dismissed";
    const data = await loadInsightsData(supabase, now);
    await syncAlerts(supabase, evaluateAlerts(alertContextFromData(data)), now, userId);
    const rows2 = await listAlerts(supabase, includeDismissed);
    return c.json({
      alerts: rows2,
      counts: countAlerts(rows2.filter((r) => r.status === "active"))
    });
  } catch (err) {
    console.error("Alerts error:", err);
    return c.json({ error: "Failed to load alerts" }, 500);
  }
});
alerts.post("/:id/dismiss", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const id = c.req.param("id");
    if (!UUID_RE2.test(id)) {
      return c.json({ error: "Invalid alert id" }, 400);
    }
    const row = await dismissAlert(supabase, id);
    if (!row) {
      return c.json({ error: "Active alert not found" }, 404);
    }
    return c.json({ success: true, alert: row });
  } catch (err) {
    console.error("Dismiss alert error:", err);
    return c.json({ error: "Failed to dismiss alert" }, 500);
  }
});
export default alerts;
