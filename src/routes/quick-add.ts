import { Hono } from "hono";
import { constantTimeEqual, extractBearerToken } from "../lib/auth";
import { kindColumns } from "../lib/kinds";
import { resolveNewPerson } from "../lib/people";
import { MAX_QUICK_SOURCE_TEXT_CHARS, MAX_QUICK_TEXT_CHARS, decideQuickExpense, quickSummary, structuredToExtraction } from "../lib/quick-expense";
import { QuickExtractionError, decideFromText, defaultQuickDeps, describeError2 } from "../lib/quick-service";
import { checkCategory, checkDate, checkKind } from "../lib/transactionInput";
import { loadExtractionContext } from "./email-webhook";

var UNIQUE_VIOLATION3 = "23505";
var MAX_KEY_CHARS = 128;
var warnedNoLimiter2 = false;
function amountFrom(value) {
  if (value === void 0 || value === null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : "invalid";
  if (typeof value === "string") {
    const n = Number(value.replace(/,/g, "").trim());
    return Number.isFinite(n) ? n : "invalid";
  }
  return "invalid";
}
function createQuickAddRoute(overrides = {}) {
  const deps = { ...defaultQuickDeps, ...overrides };
  const quickAdd = new Hono();
  const fail2 = (status, message) => ({ body: { status: "error", message }, status });
  quickAdd.post("/", async (c) => {
    try {
      const bearer = extractBearerToken(c.req.header("Authorization"));
      const keyHeader = (c.req.header("x-quickadd-key") ?? "").trim();
      let userId = null;
      let userToken = null;

      if (bearer) {
        const { data: { user } } = await deps.getDb(c.env).auth.getUser(bearer);
        if (user) {
          userId = user.id;
          userToken = bearer;
        }
      }

      if (!userId && keyHeader) {
        const { data: profile } = await deps.getDb(c.env).from("user_profiles").select("id").eq("quickadd_key", keyHeader).maybeSingle();
        if (profile) {
          userId = profile.id;
        } else if (c.env.QUICKADD_KEY && await constantTimeEqual(keyHeader, c.env.QUICKADD_KEY)) {
          const { data: fallbackProfile } = await deps.getDb(c.env).from("user_profiles").select("id").limit(1).maybeSingle();
          if (fallbackProfile) userId = fallbackProfile.id;
        }
      }

      if (!userId) {
        return c.json({ status: "unauthorized", message: "Wrong or missing quick-add key or session" }, 401);
      }

      const limiter = c.env.QUICKADD_LIMITER;
      if (limiter) {
        const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
        const { success } = await limiter.limit({ key: `quickadd:${userId}:${ip}` });
        if (!success) return c.json({ status: "rate_limited", message: "Too many requests. Try again in a minute." }, 429);
      } else if (!warnedNoLimiter2) {
        warnedNoLimiter2 = true;
        console.warn("QUICKADD_LIMITER binding is absent: quick-add rate limiting is disabled");
      }
      const dryRun = c.req.query("dry_run") === "true";
      let raw2;
      try {
        raw2 = await c.req.json();
      } catch {
        const f = fail2(400, "Body must be valid JSON");
        return c.json(f.body, f.status);
      }
      if (typeof raw2 !== "object" || raw2 === null || Array.isArray(raw2)) {
        const f = fail2(400, "Body must be a JSON object");
        return c.json(f.body, f.status);
      }
      const body = raw2;
      let idempotencyKey = null;
      if (body.idempotency_key !== void 0 && body.idempotency_key !== null) {
        const k = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
        if (k.length < 1 || k.length > MAX_KEY_CHARS) {
          const f = fail2(400, `idempotency_key must be 1 to ${MAX_KEY_CHARS} characters`);
          return c.json(f.body, f.status);
        }
        idempotencyKey = k;
      }
      const textInput = typeof body.text === "string" ? body.text.trim() : "";
      const hasText = textInput !== "";
      const hasStructured = body.amount !== void 0;
      if (body.text !== void 0 && typeof body.text !== "string") {
        const f = fail2(400, "text must be a string");
        return c.json(f.body, f.status);
      }
      if (hasText && hasStructured) {
        const f = fail2(400, "Send either text or amount, not both");
        return c.json(f.body, f.status);
      }
      if (!hasText && !hasStructured) {
        const f = fail2(400, 'Send "text" (for example "500 lunch") or a structured "amount"');
        return c.json(f.body, f.status);
      }
      if (textInput.length > MAX_QUICK_TEXT_CHARS) {
        const f = fail2(400, `text must be at most ${MAX_QUICK_TEXT_CHARS} characters`);
        return c.json(f.body, f.status);
      }
      const db = userToken ? deps.getDb(c.env, userToken) : deps.getDb(c.env);
      if (idempotencyKey && !dryRun) {
        const existing = await findByKey(db, idempotencyKey, userId);
        if (existing.error) {
          console.error("Quick-add duplicate lookup failed:", existing.error);
          const f = fail2(500, "Could not check for duplicates. Nothing was added.");
          return c.json(f.body, f.status);
        }
        if (existing.row) return c.json(duplicateResponse(existing.row));
      }
      let decision;
      let sourceText = null;
      if (hasText) {
        try {
          const result = await decideFromText(c.env, db, deps, textInput);
          decision = result.decision;
          sourceText = result.sourceText.slice(0, MAX_QUICK_SOURCE_TEXT_CHARS);
        } catch (err) {
          if (err instanceof QuickExtractionError) {
            console.error("Quick-add extraction failed:", err.message);
            const f = fail2(502, "I couldn't understand that right now. Nothing was added. Try again.");
            return c.json(f.body, f.status);
          }
          throw err;
        }
      } else {
        const parsed = parseStructured(body);
        if ("error" in parsed) {
          const f = fail2(400, parsed.error);
          return c.json(f.body, f.status);
        }
        const context = await loadExtractionContext(db);
        decision = decideQuickExpense(structuredToExtraction(parsed.value), {
          rules: context.rules,
          knownCategories: context.categories,
          now: deps.now(),
          explicitCategory: parsed.value.category,
          accounts: context.accounts,
          incomeCategories: context.incomeCategories,
          sourceText: parsed.value.counterparty
        });
      }
      if (dryRun) {
        return c.json({ status: "dry_run", dry_run: true, message: decision.message, decision });
      }
      if (decision.status !== "ready") {
        return c.json({ status: decision.status, message: decision.message }, 422);
      }
      const { draft } = decision;
      const who = await resolveNewPerson(db, { merchant: draft.merchant, merchantRaw: decision.merchant_raw, accountId: draft.account_id ?? null, texts: [sourceText, draft.note], kind: draft.kind });
      const { data: transaction, error: insertError } = await db.from("transactions").insert({
        ...who.ok && who.value && draft.kind !== "transfer" ? { person: who.value } : {},
        amount: draft.amount,
        merchant: draft.merchant,
        category: draft.category,
        date: draft.date,
        notes: draft.note,
        source: "quick",
        external_id: idempotencyKey,
        merchant_raw: decision.merchant_raw,
        source_text: sourceText,
        ...userId ? { user_id: userId } : {},
        // Plain expenses omit the kind columns so they keep saving before the kind SQL has run.
        ...kindColumns(draft)
      }).select().single();
      if (insertError) {
        if (insertError.code === UNIQUE_VIOLATION3 && idempotencyKey) {
          const existing = await findByKey(db, idempotencyKey, userId);
          if (existing.row) return c.json(duplicateResponse(existing.row));
          return c.json({ status: "duplicate", message: "Already added." });
        }
        console.error("Quick-add insert failed:", insertError.code ?? insertError.message);
        const f = fail2(500, "Could not save that. Nothing was added.");
        return c.json(f.body, f.status);
      }
      return c.json({ status: "inserted", message: decision.message, summary: decision.summary, transaction });
    } catch (err) {
      console.error("Quick-add error:", describeError2(err));
      const f = fail2(500, "Something went wrong. Nothing was added.");
      return c.json(f.body, f.status);
    }
  });
  return quickAdd;
}
async function findByKey(db, key, userId) {
  let query = db.from("transactions").select("*").eq("source", "quick").eq("external_id", key);
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query.maybeSingle();
  if (error) return { row: null, error: error.code ?? error.message };
  return { row: data ?? null, error: null };
}
function duplicateResponse(row) {
  const summary = quickSummary({ amount: Number(row.amount), merchant: row.merchant, category: row.category, kind: row.kind });
  return { status: "duplicate", message: `Already added: ${summary}`, summary, transaction: row };
}
function parseStructured(body) {
  const unknown = Object.keys(body).filter(
    (k) => !["amount", "merchant", "category", "date", "note", "idempotency_key", "text", "kind", "counterparty"].includes(k)
  );
  if (unknown.length > 0) return { error: `Unknown field(s): ${unknown.join(", ")}` };
  const amount = amountFrom(body.amount);
  if (amount === "invalid") return { error: "amount must be a number" };
  let merchant = null;
  if (body.merchant !== void 0 && body.merchant !== null && body.merchant !== "") {
    if (typeof body.merchant !== "string" || body.merchant.length > 300) return { error: "merchant must be a string of at most 300 characters" };
    merchant = body.merchant;
  }
  let category = null;
  if (body.category !== void 0 && body.category !== null && body.category !== "") {
    const c = checkCategory(body.category);
    if (!c.ok) return { error: c.error };
    category = c.value;
  }
  let date = null;
  if (body.date !== void 0 && body.date !== null && body.date !== "") {
    const d = checkDate(body.date);
    if (!d.ok) return { error: d.error };
    date = d.value;
  }
  let note = null;
  if (body.note !== void 0 && body.note !== null && body.note !== "") {
    if (typeof body.note !== "string" || body.note.length > 500) return { error: "note must be a string of at most 500 characters" };
    note = body.note;
  }
  let kind = null;
  if (body.kind !== void 0 && body.kind !== null && body.kind !== "") {
    const k = checkKind(body.kind);
    if (!k.ok) return { error: k.error };
    kind = k.value;
  }
  let counterparty = null;
  if (body.counterparty !== void 0 && body.counterparty !== null && body.counterparty !== "") {
    if (typeof body.counterparty !== "string" || body.counterparty.length > 120) return { error: "counterparty must be a string of at most 120 characters" };
    counterparty = body.counterparty;
  }
  return { value: { amount, merchant, date, note, category, kind, counterparty } };
}
export default createQuickAddRoute();
