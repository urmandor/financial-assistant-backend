import { Hono } from "hono";
import { createAccount, deleteAccount, listAccounts, parseAccountCreate, parseAccountPatch, updateAccount } from "../lib/accounts";
import { PEOPLE_NEED_SQL, resolvePersonName } from "../lib/people";
import { getSupabase } from "../lib/supabase";
import { UUID_RE } from "../lib/transactionAdmin";

async function splitDefaultPerson(db, body) {
  if (typeof body !== "object" || body === null || Array.isArray(body) || !("default_person" in body)) return { body, person: { present: false } };
  const { default_person, ...rest } = body;
  const who = await resolvePersonName(db, default_person);
  if (!who.ok) return { error: who.error };
  return { body: rest, person: { present: true, value: who.value } };
}
async function saveDefaultPerson(db, id, person) {
  if (!person.present) return null;
  const { error } = await db.from("accounts").update({ default_person: person.value }).eq("id", id);
  return error ? PEOPLE_NEED_SQL : null;
}
function createAccountsRoute(overrides = {}) {
  const getDb = overrides.getDb ?? getSupabase;
  const accounts = new Hono();
  accounts.get("/", async (c) => {
    try {
      const db = c.get("db") ?? getDb(c.env, c.get("token"));
      const { data, error } = await listAccounts(db);
      if (error || !data) {
        console.error("Accounts list error:", error?.message);
        return c.json({ error: "Failed to fetch accounts (has database/alter-transaction-kinds.sql been run?)" }, 500);
      }
      return c.json({ accounts: data });
    } catch (err) {
      console.error("Accounts error:", err);
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  accounts.post("/", async (c) => {
    try {
      const db = c.get("db") ?? getDb(c.env, c.get("token"));
      const userId = c.get("userId");
      const split = await splitDefaultPerson(db, await c.req.json().catch(() => null));
      if ("error" in split) return c.json({ error: split.error }, 400);
      const parsed = parseAccountCreate(split.body);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      const res = await createAccount(db, { ...parsed.value, ...userId ? { user_id: userId } : {} });
      if (!res.ok) return c.json({ error: res.error }, res.status);
      const personError = await saveDefaultPerson(db, res.account.id, split.person);
      if (personError) return c.json({ error: personError }, 400);
      return c.json({ success: true, account: split.person.present ? { ...res.account, default_person: split.person.value } : res.account }, 201);
    } catch (err) {
      console.error("Accounts error:", err);
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  accounts.patch("/:id", async (c) => {
    try {
      const id = c.req.param("id");
      if (!UUID_RE.test(id)) return c.json({ error: "Invalid account id" }, 400);
      const db = c.get("db") ?? getDb(c.env, c.get("token"));
      const split = await splitDefaultPerson(db, await c.req.json().catch(() => null));
      if ("error" in split) return c.json({ error: split.error }, 400);
      const onlyPerson = split.person.present && typeof split.body === "object" && split.body !== null && Object.keys(split.body).length === 0;
      let account;
      if (onlyPerson) {
        const { data: found } = await db.from("accounts").select("*").eq("id", id).maybeSingle();
        if (!found) return c.json({ error: "Account not found" }, 404);
        account = found;
      } else {
        const parsed = parseAccountPatch(split.body);
        if (!parsed.ok) return c.json({ error: parsed.error }, 400);
        const res = await updateAccount(db, id, parsed.value);
        if (!res.ok) return c.json({ error: res.error }, res.status);
        account = res.account;
      }
      const personError = await saveDefaultPerson(db, id, split.person);
      if (personError) return c.json({ error: personError }, 400);
      return c.json({ success: true, account: split.person.present ? { ...account, default_person: split.person.value } : account });
    } catch (err) {
      console.error("Accounts error:", err);
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  accounts.delete("/:id", async (c) => {
    try {
      const id = c.req.param("id");
      if (!UUID_RE.test(id)) return c.json({ error: "Invalid account id" }, 400);
      const db = c.get("db") ?? getDb(c.env, c.get("token"));
      const res = await deleteAccount(db, id);
      if (!res.ok) return c.json({ error: res.error }, res.status);
      return c.json({ success: true, deleted: res.account });
    } catch (err) {
      console.error("Accounts error:", err);
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  return accounts;
}
export default createAccountsRoute();
