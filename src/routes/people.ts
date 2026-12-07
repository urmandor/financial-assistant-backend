import { Hono } from "hono";
import { createPerson, deletePerson, listPeople, loadBalances, peopleSummary, renamePerson, setPersonIdentifiers } from "../lib/people";
import { getSupabase } from "../lib/supabase";

export const people = new Hono();
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
people.get("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const [rows2, balances] = await Promise.all([listPeople(supabase), loadBalances(supabase)]);
    const byName = new Map(balances.map((b) => [b.name, b]));
    return c.json({
      people: rows2.map((p) => ({
        ...p,
        total_spent_for: byName.get(p.name)?.total_spent_for ?? 0,
        total_repaid: byName.get(p.name)?.total_repaid ?? 0,
        balance_owed: byName.get(p.name)?.balance_owed ?? 0,
        balance_text: byName.get(p.name)?.balance_text ?? `Settled with ${p.name}`,
        identifiers: Array.isArray(p.identifiers) ? p.identifiers : [],
        transaction_count: byName.get(p.name)?.transaction_count ?? 0
      }))
    });
  } catch (err) {
    console.error("People error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
people.get("/summary", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const from = c.req.query("from") ?? null;
    const to = c.req.query("to") ?? null;
    if (from && !DATE_RE.test(from) || to && !DATE_RE.test(to)) return c.json({ error: "from and to must be YYYY-MM-DD" }, 400);
    return c.json(await peopleSummary(supabase, from, to));
  } catch (err) {
    console.error("People summary error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
people.post("/", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => null);
    const name = body && typeof body === "object" ? body.name : void 0;
    const res = await createPerson(supabase, name, userId);
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json({ success: true, person: res.value }, 201);
  } catch (err) {
    console.error("People error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
people.patch("/:name", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const body = await c.req.json().catch(() => null);
    const obj = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    if (obj.name === void 0 && obj.identifiers === void 0) return c.json({ error: "Provide name and/or identifiers" }, 400);
    let current = c.req.param("name");
    let person;
    if (obj.name !== void 0) {
      const res = await renamePerson(supabase, current, obj.name);
      if (!res.ok) return c.json({ error: res.error }, res.status);
      person = res.value;
      current = res.value.name;
    }
    if (obj.identifiers !== void 0) {
      const res = await setPersonIdentifiers(supabase, current, obj.identifiers);
      if (!res.ok) return c.json({ error: res.error }, res.status);
      person = res.value;
    }
    return c.json({ success: true, person });
  } catch (err) {
    console.error("People error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
people.delete("/:name", async (c) => {
  try {
    const supabase = c.get("db") ?? getSupabase(c.env, c.get("token"));
    const res = await deletePerson(supabase, c.req.param("name"), c.req.query("confirm") === "true");
    if (!res.ok) {
      if (res.status === 409 && "summary" in res) return c.json({ error: res.error, needs_confirmation: true, summary: res.summary }, 409);
      return c.json({ error: res.error }, res.status);
    }
    return c.json({ success: true, ...res.value });
  } catch (err) {
    console.error("People error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
export default people;
