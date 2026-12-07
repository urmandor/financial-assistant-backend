import { Hono } from "hono";
import { categoryImpact, createCategoryWithRules, deleteCategory, listCategorySummaries, renameCategory } from "../lib/categories";
import { getSupabase } from "../lib/supabase";

var categories = new Hono();
categories.get("/", async (c) => {
  try {
    const db = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const summaries = await listCategorySummaries(db);
    return c.json({ categories: summaries });
  } catch (err) {
    console.error("Categories error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
categories.post("/", async (c) => {
  try {
    const db = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Body must be a JSON object" }, 400);
    }
    const result = await createCategoryWithRules(db, { ...body, ...userId ? { user_id: userId } : {} });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.output);
  } catch (err) {
    console.error("Categories error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
categories.get("/:name/impact", async (c) => {
  try {
    const db = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await categoryImpact(db, c.req.param("name"));
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.output);
  } catch (err) {
    console.error("Categories error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
categories.patch("/:name", async (c) => {
  try {
    const db = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Body must be a JSON object" }, 400);
    }
    const result = await renameCategory(db, c.req.param("name"), body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.output);
  } catch (err) {
    console.error("Categories error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
categories.delete("/:name", async (c) => {
  try {
    const db = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const result = await deleteCategory(db, c.req.param("name"), c.req.query("reassign_to"));
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.output);
  } catch (err) {
    console.error("Categories error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default categories;
