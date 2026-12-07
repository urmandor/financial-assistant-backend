import { Hono } from "hono";
import { generateAndStoreDigest } from "../lib/digest";
import { getSupabase } from "../lib/supabase";

var digests = new Hono();
var UUID_RE3 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var DEFAULT_LIMIT = 8;
var MAX_LIMIT = 52;
digests.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const rawLimit = c.req.query("limit");
    let limit = DEFAULT_LIMIT;
    if (rawLimit !== void 0) {
      limit = Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        return c.json({ error: `limit must be an integer between 1 and ${MAX_LIMIT}` }, 400);
      }
    }
    const { data, error } = await supabase.from("digests").select("*").order("period_end", { ascending: false }).limit(limit);
    if (error) {
      console.error("Fetch digests error:", error);
      return c.json({ error: "Failed to fetch digests" }, 500);
    }
    return c.json({ digests: data ?? [] });
  } catch (err) {
    console.error("Digests error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
digests.get("/latest", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { data, error } = await supabase.from("digests").select("*").order("period_end", { ascending: false }).limit(1).maybeSingle();
    if (error) {
      console.error("Fetch latest digest error:", error);
      return c.json({ error: "Failed to fetch digest" }, 500);
    }
    return c.json({ digest: data ?? null });
  } catch (err) {
    console.error("Digests error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
digests.post("/generate", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const digest = await generateAndStoreDigest(supabase, new Date(), userId);
    return c.json({ success: true, digest });
  } catch (err) {
    console.error("Generate digest error:", err);
    return c.json({ error: "Failed to generate digest" }, 500);
  }
});
digests.post("/:id/read", async (c) => {
  try {
    const id = c.req.param("id");
    if (!UUID_RE3.test(id)) {
      return c.json({ error: "Invalid digest id" }, 400);
    }
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const { error } = await supabase.from("digests").update({ read_at: (new Date()).toISOString() }).eq("id", id).is("read_at", null);
    if (error) {
      console.error("Mark digest read error:", error);
      return c.json({ error: "Failed to mark digest read" }, 500);
    }
    const { data, error: fetchError } = await supabase.from("digests").select("*").eq("id", id).maybeSingle();
    if (fetchError) {
      console.error("Fetch digest error:", fetchError);
      return c.json({ error: "Failed to fetch digest" }, 500);
    }
    if (!data) {
      return c.json({ error: "Digest not found" }, 404);
    }
    return c.json({ success: true, digest: data });
  } catch (err) {
    console.error("Digests error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default digests;
