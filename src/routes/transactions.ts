import { Hono } from "hono";
import { TX_KINDS, isMissingColumnError, isTxKind, kindColumns, summarizeByKind } from "../lib/kinds";
import { karachiToday } from "../lib/months";
import { PEOPLE_NEED_SQL, personColumnError, resolveNewPerson, resolvePersonName } from "../lib/people";
import { MAX_QUICK_TEXT_CHARS } from "../lib/quick-expense";
import { QuickExtractionError, decideFromText, defaultQuickDeps, describeError2 } from "../lib/quick-service";
import { UUID_RE, deleteTransactions, findTransactions, undoLastDelete, updateTransaction } from "../lib/transactionAdmin";
import { checkAccountId, checkAmount, checkCategory, checkDate, checkKind, checkMerchant, checkNotes2, checkSearch, parseNewTransaction, searchOrFilter } from "../lib/transactionInput";
import { resolveCategoryForNew, resolveUpdateChanges } from "../lib/transactionKinds";

var transactions = new Hono();
var SUMMARY_ROW_CAP = 5e3;
transactions.get("/", async (c) => {
  try {
    const supabase = c.get("db");
    const userId = c.get("userId");
    const limit = Number(c.req.query("limit") ?? "50");
    const offset = Number(c.req.query("offset") ?? "0");
    const category = c.req.query("category");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const kind = c.req.query("kind");
    if (kind !== void 0 && kind !== "" && !isTxKind(kind)) {
      return c.json({ error: `kind must be one of: ${TX_KINDS.join(", ")}` }, 400);
    }
    const search = checkSearch(c.req.query("q"));
    if (!search.ok) return c.json({ error: search.error }, 400);
    let query = supabase.from("transactions").select("*", { count: "exact" }).order("date", { ascending: false }).order("created_at", { ascending: false }).range(offset, offset + limit - 1);
    if (userId) query = query.eq("user_id", userId);
    if (category) query = query.eq("category", category);
    if (from) query = query.gte("date", from);
    if (to) query = query.lte("date", to);
    if (kind) query = query.eq("kind", kind);
    if (search.value) query = query.or(searchOrFilter(search.value));
    const personParam = (c.req.query("person") ?? "").trim();
    if (personParam && personParam.toLowerCase() !== "all") {
      const who = await resolvePersonName(supabase, personParam);
      if (!who.ok) return c.json({ error: who.error }, who.status === 404 ? 404 : 400);
      query = who.value === null ? query.is("person", null) : query.eq("person", who.value);
    }
    let windowQuery = supabase.from("transactions").select("amount, category, kind, person").order("date", { ascending: false }).limit(SUMMARY_ROW_CAP);
    if (userId) windowQuery = windowQuery.eq("user_id", userId);
    if (category) windowQuery = windowQuery.eq("category", category);
    if (from) windowQuery = windowQuery.gte("date", from);
    if (to) windowQuery = windowQuery.lte("date", to);
    if (search.value) windowQuery = windowQuery.or(searchOrFilter(search.value));
    let [{ data, error, count }, windowRes] = await Promise.all([query, windowQuery]);
    if (windowRes.error && isMissingColumnError(windowRes.error)) {
      let w = supabase.from("transactions").select("amount, category, kind").order("date", { ascending: false }).limit(SUMMARY_ROW_CAP);
      if (category) w = w.eq("category", category);
      if (from) w = w.gte("date", from);
      if (to) w = w.lte("date", to);
      if (search.value) w = w.or(searchOrFilter(search.value));
      windowRes = await w;
    }
    if (error && personParam && isMissingColumnError(error)) return c.json({ error: PEOPLE_NEED_SQL }, 400);
    if (error || windowRes.error) {
      console.error("Fetch error:", error ?? windowRes.error);
      return c.json({ error: "Failed to fetch transactions" }, 500);
    }
    return c.json({
      transactions: data ?? [],
      total_count: count ?? 0,
      summary: summarizeByKind(windowRes.data ?? [])
    });
  } catch (err) {
    console.error("Transactions error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
var EDITABLE_FIELDS = ["merchant", "amount", "category", "date", "notes", "kind", "account_id", "counterparty_account_id", "person"];
var NOTHING_TO_UNDO = "There is no deleted transaction to undo";
function parseChanges(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Request body must be a JSON object" };
  }
  const input = body;
  const unknown = Object.keys(input).filter((k) => !EDITABLE_FIELDS.includes(k));
  if (unknown.length > 0) return { error: `Unknown field(s): ${unknown.join(", ")}` };
  const changes = {};
  if (input.merchant !== void 0) {
    const r = checkMerchant(input.merchant);
    if (!r.ok) return { error: r.error };
    changes.merchant = r.value;
  }
  if (input.amount !== void 0) {
    const r = checkAmount(input.amount);
    if (!r.ok) return { error: r.error };
    changes.amount = r.value;
  }
  if (input.category !== void 0) {
    const r = checkCategory(input.category);
    if (!r.ok) return { error: r.error };
    changes.category = r.value;
  }
  if (input.date !== void 0) {
    const r = checkDate(input.date);
    if (!r.ok) return { error: r.error };
    changes.date = r.value;
  }
  if (input.notes !== void 0) {
    const r = checkNotes2(input.notes);
    if (!r.ok) return { error: r.error };
    changes.notes = r.value;
  }
  if (input.kind !== void 0) {
    const r = checkKind(input.kind);
    if (!r.ok) return { error: r.error };
    changes.kind = r.value;
  }
  if (input.account_id !== void 0) {
    const r = checkAccountId(input.account_id, "account_id");
    if (!r.ok) return { error: r.error };
    changes.account_id = r.value;
  }
  if (input.counterparty_account_id !== void 0) {
    const r = checkAccountId(input.counterparty_account_id, "counterparty_account_id");
    if (!r.ok) return { error: r.error };
    changes.counterparty_account_id = r.value;
  }
  if (input.person !== void 0) {
    if (input.person !== null && typeof input.person !== "string") return { error: 'person must be a name, "me" or null' };
    changes.person = input.person;
  }
  if (Object.keys(changes).length === 0) {
    return { error: `Provide at least one of: ${EDITABLE_FIELDS.join(", ")}` };
  }
  return { changes };
}
transactions.post("/undo-delete", async (c) => {
  try {
    const supabase = c.get("db");
    const userId = c.get("userId");
    const { data, error } = await undoLastDelete(supabase, userId);
    if (error || !data) {
      if (error?.message === NOTHING_TO_UNDO) {
        return c.json({ success: true, restored: [], message: "Nothing to undo" });
      }
      console.error("Undo delete error:", error);
      return c.json({ error: "Failed to undo the delete" }, 500);
    }
    return c.json({ success: true, restored: data.restored, skipped: data.skipped });
  } catch (err) {
    console.error("Undo delete error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
transactions.patch("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Invalid transaction id" }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = parseChanges(body);
    if ("error" in parsed) return c.json({ error: parsed.error }, 400);
    const supabase = c.get("db");
    const { data: found, error: findError } = await findTransactions(supabase, { id });
    if (findError || !found) {
      console.error("Transaction lookup error:", findError);
      return c.json({ error: "Failed to look up transaction" }, 500);
    }
    if (found.length === 0) return c.json({ error: "Transaction not found" }, 404);
    if (parsed.changes.person !== void 0) {
      const who = await resolvePersonName(supabase, parsed.changes.person);
      if (!who.ok) return c.json({ error: who.error }, 400);
      parsed.changes.person = who.value;
    }
    const resolved = await resolveUpdateChanges(supabase, found[0], parsed.changes);
    if (!resolved.ok) return c.json({ error: resolved.error }, 400);
    const { data, error } = await updateTransaction(supabase, id, resolved.value);
    if (error || !data) {
      if (/violates foreign key|23503/i.test(error?.message ?? "")) return c.json({ error: "Unknown account" }, 400);
      if (/person/i.test(error?.message ?? "") && /column|does not exist|schema cache/i.test(error?.message ?? "")) return c.json({ error: PEOPLE_NEED_SQL }, 400);
      console.error("Transaction update error:", error);
      return c.json({ error: "Failed to update transaction" }, 500);
    }
    return c.json({ success: true, transaction: data.after, before: data.before });
  } catch (err) {
    console.error("Transaction update error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
transactions.delete("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "Invalid transaction id" }, 400);
    const supabase = c.get("db");
    const { data: found, error: findError } = await findTransactions(supabase, { id });
    if (findError || !found) {
      console.error("Transaction lookup error:", findError);
      return c.json({ error: "Failed to look up transaction" }, 500);
    }
    if (found.length === 0) return c.json({ error: "Transaction not found" }, 404);
    const { data: removed, error } = await deleteTransactions(supabase, found, c.get("userId"));
    if (error || !removed) {
      console.error("Transaction delete error:", error);
      return c.json({ error: "Delete was NOT performed: the undo history could not be recorded, so nothing was removed." }, 500);
    }
    return c.json({ success: true, deleted: removed[0] });
  } catch (err) {
    console.error("Transaction delete error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
function createTransactionsRoute(overrides = {}) {
  const deps = { ...defaultQuickDeps, ...overrides };
  const router = new Hono();
  router.use("*", async (c, next) => {
    if (!c.get("db")) {
      c.set("db", deps.getDb(c.env, c.get("token")));
    }
    await next();
  });
  router.post("/", async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      const parsed = parseNewTransaction(body);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      const input = parsed.value;
      const db = c.get("db") ?? deps.getDb(c.env, c.get("token"));
      const userId = c.get("userId");
      const category = await resolveCategoryForNew(db, input.kind, input.category, input.merchant);
      if (!category.ok) return c.json({ error: category.error }, 400);
      const who = await resolveNewPerson(db, { explicit: input.person, merchant: input.merchant, accountId: input.account_id, kind: input.kind });
      if (!who.ok) return c.json({ error: who.error }, 400);
      const { data, error } = await db.from("transactions").insert({
        ...userId ? { user_id: userId } : {},
        ...who.value && input.kind !== "transfer" ? { person: who.value } : {},
        amount: input.amount,
        merchant: input.merchant,
        category: category.value,
        date: input.date ?? karachiToday(deps.now()),
        notes: input.notes,
        source: "manual",
        ...kindColumns(input)
      }).select().single();
      if (error || !data) {
        if (error?.code === "23503") return c.json({ error: "Unknown account" }, 400);
        const needSql = personColumnError(error);
        if (needSql && who.value) return c.json({ error: needSql }, 400);
        console.error("Transaction create error:", error?.code ?? error?.message);
        return c.json({ error: "Failed to create transaction" }, 500);
      }
      return c.json({ success: true, transaction: data }, 201);
    } catch (err) {
      console.error("Transaction create error:", describeError2(err));
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  router.post("/parse", async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      const text5 = body && typeof body === "object" && !Array.isArray(body) ? body.text : void 0;
      const trimmed = typeof text5 === "string" ? text5.trim() : "";
      if (trimmed.length < 1 || trimmed.length > MAX_QUICK_TEXT_CHARS) {
        return c.json({ error: `text must be 1 to ${MAX_QUICK_TEXT_CHARS} characters` }, 400);
      }
      const db = c.get("db") ?? deps.getDb(c.env, c.get("token"));
      let result;
      try {
        result = await decideFromText(c.env, db, deps, trimmed);
      } catch (err) {
        if (err instanceof QuickExtractionError) {
          console.error("Parse extraction failed:", err.message);
          return c.json({ error: "Could not read that right now. Fill the fields in by hand or try again." }, 502);
        }
        throw err;
      }
      const { decision, extracted } = result;
      if (decision.status !== "ready") return c.json({ status: decision.status, message: decision.message, draft: null });
      const confidence = decision.merchant_defaulted || decision.category_source === "uncategorized" ? "low" : "high";
      return c.json({
        status: "ok",
        message: "Filled in. Check it and save.",
        draft: decision.draft,
        confidence,
        category_source: decision.category_source,
        merchant_defaulted: decision.merchant_defaulted,
        reason: extracted.reason
      });
    } catch (err) {
      console.error("Parse error:", describeError2(err));
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  router.route("/", transactions);
  return router;
}
export default createTransactionsRoute();
