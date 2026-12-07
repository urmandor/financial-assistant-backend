import { Hono } from "hono";
import { loadAccountsSafe } from "../lib/accounts";
import { constantTimeEqual } from "../lib/auth";
import { getKnownCategories, getKnownIncomeCategories } from "../lib/categories";
import { buildSourceText, decideFromExtraction, fallbackMessageId, normalizePayload } from "../lib/email-alert";
import { extractTransactionFromEmail, getGenAI } from "../lib/gemini";
import { isMissingColumnError, kindColumns } from "../lib/kinds";
import { karachiToday } from "../lib/months";
import { applyDefaultPeople } from "../lib/people";
import { getSupabase } from "../lib/supabase";

var defaultDeps = {
  extract: (env2, emailText, receivedAtDate, ctx) => extractTransactionFromEmail(getGenAI(env2.GEMINI_API_KEY), emailText, receivedAtDate, ctx),
  getDb: getSupabase,
  now: () => new Date()
};
var UNIQUE_VIOLATION2 = "23505";
function buildEmailText(p) {
  const receivedLine = p.receivedAt ? `Received: ${p.receivedAt.toISOString()}
` : "";
  return `${p.from ? `From: ${p.from}
` : ""}${p.subject ? `Subject: ${p.subject}
` : ""}${receivedLine}
${p.content}`;
}
var EXAMPLE_LIMIT = 60;
export async function loadExtractionContext(db, userId) {
  let examples = [];
  let rules2 = [];
  try {
    let q = db.from("rules").select("*");
    if (userId) q = q.eq("user_id", userId);
    const { data, error } = await q;
    if (!error) {
      rules2 = data ?? [];
    }
  } catch {
  }
  try {
    const recent = (expenseOnly) => {
      let q = db.from("transactions").select("merchant, category").neq("category", "Uncategorized").order("date", { ascending: false }).order("created_at", { ascending: false }).limit(400);
      if (userId) q = q.eq("user_id", userId);
      return expenseOnly ? q.eq("kind", "expense") : q;
    };
    let { data, error } = await recent(true);
    if (error && isMissingColumnError(error)) ({ data, error } = await recent(false));
    if (!error) {
      const seen = new Set();
      for (const r of data ?? []) {
        const merchant = (r.merchant ?? "").trim();
        const category = (r.category ?? "").trim();
        if (!merchant || !category || category.toLowerCase() === "uncategorized") continue;
        const key = merchant.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        examples.push({ merchant, category });
        if (examples.length >= EXAMPLE_LIMIT) break;
      }
    }
  } catch {
    examples = [];
  }
  const [categories2, accounts, incomeCategories] = await Promise.all([
    getKnownCategories(db, { rules: rules2 }),
    loadAccountsSafe(db),
    getKnownIncomeCategories(db)
  ]);
  return { categories: categories2, examples, rules: rules2, accounts, incomeCategories };
}
function emailInsertPayload(row, externalId) {
  const { kind, account_id, counterparty_account_id, ...rest } = row;
  return { ...rest, ...kindColumns({ kind, account_id, counterparty_account_id }), source: "email", external_id: externalId };
}
function describeError(err) {
  if (err instanceof Error) {
    const status = err.status;
    return `${err.name}${status !== void 0 ? ` (${String(status)})` : ""}`;
  }
  return "unknown error";
}
function createEmailWebhook(overrides = {}) {
  const deps = { ...defaultDeps, ...overrides };
  const emailWebhook = new Hono();
  emailWebhook.post("/", async (c) => {
    try {
      const expectedSecret = c.env.EMAIL_WEBHOOK_SECRET;
      if (!expectedSecret) {
        console.error("EMAIL_WEBHOOK_SECRET is not configured \u2014 refusing all webhook requests");
        return c.json({ error: "Webhook not configured" }, 500);
      }
      if (!await constantTimeEqual(c.req.header("x-webhook-secret") ?? "", expectedSecret)) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      const dryRun = c.req.query("dry_run") === "true";
      let raw2;
      try {
        raw2 = await c.req.json();
      } catch {
        return c.json({ error: "Body must be valid JSON" }, 400);
      }
      const normalized = normalizePayload(raw2);
      if (!normalized.ok) return c.json({ error: normalized.error }, 400);
      const payload = normalized.payload;
      const externalId = payload.messageId ?? await fallbackMessageId(payload);
      const db = deps.getDb(c.env);

      // Resolve user from user_id, to, or email
      const targetEmail = raw2.to || raw2.user_email || raw2.recipient;
      let userId = raw2.user_id ?? null;
      if (!userId && targetEmail) {
        const { data: userProfile } = await db.from("user_profiles").select("id").eq("email", targetEmail).maybeSingle();
        if (userProfile) userId = userProfile.id;
      }
      if (!userId) {
        const { data: owner } = await db.from("user_profiles").select("id").limit(1).maybeSingle();
        if (owner) userId = owner.id;
      }

      if (!dryRun) {
        let q = db.from("transactions").select("id").eq("source", "email").eq("external_id", externalId);
        if (userId) q = q.eq("user_id", userId);
        const { data: existing, error: lookupError } = await q.maybeSingle();
        if (lookupError) {
          console.error("Email webhook duplicate lookup failed:", lookupError.code ?? lookupError.message);
          return c.json({ error: "Failed to check for duplicates" }, 500);
        }
        if (existing) return c.json({ status: "duplicate" });
      }
      const now = deps.now();
      const context = await loadExtractionContext(db, userId);
      let extracted;
      try {
        extracted = await deps.extract(c.env, buildEmailText(payload), karachiToday(payload.receivedAt ?? now), {
          categories: context.categories,
          examples: context.examples,
          accounts: context.accounts,
          incomeCategories: context.incomeCategories
        });
      } catch (err) {
        console.error("Email webhook extraction failed:", describeError(err));
        return c.json({ error: "Extraction failed" }, 502);
      }
      const decision = decideFromExtraction(extracted, {
        receivedAtDate: payload.receivedAt,
        now,
        emailText: buildSourceText(payload),
        rules: context.rules,
        knownCategories: context.categories,
        accounts: context.accounts,
        incomeCategories: context.incomeCategories
      });
      if (dryRun) return c.json({ status: "dry_run", decision, extracted });
      if (decision.action === "skip") return c.json({ status: "skipped", kind: decision.kind, reason: decision.reason });
      if (decision.action === "review" || !decision.row) {
        return c.json({ status: "review", reason: decision.reason, extracted });
      }
      const { data: transaction, error: insertError } = await db.from("transactions").insert({
        ...(await applyDefaultPeople(db, [emailInsertPayload(decision.row, externalId)]))[0],
        ...userId ? { user_id: userId } : {}
      }).select().single();
      if (insertError) {
        if (insertError.code === UNIQUE_VIOLATION2) return c.json({ status: "duplicate" });
        console.error("Email webhook insert failed:", insertError.code ?? insertError.message);
        return c.json({ error: "Failed to save transaction" }, 500);
      }
      return c.json({ status: "inserted", transaction });
    } catch (err) {
      console.error("Email webhook error:", describeError(err));
      return c.json({ error: "Internal server error" }, 500);
    }
  });
  return emailWebhook;
}
export default createEmailWebhook();
