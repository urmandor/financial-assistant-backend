import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { parseAllowedOrigins, requireAuth } from "./lib/auth";
import { generateAndStoreDigest } from "./lib/digest";
import { getSupabase } from "./lib/supabase";
import { invalidateUserCache } from "./lib/userCache";
import accounts from "./routes/accounts";
import actuals from "./routes/actuals";
import alerts from "./routes/alerts";
import assumptions from "./routes/assumptions";
import auth from "./routes/auth";
import buckets from "./routes/buckets";
import budgets from "./routes/budgets";
import categories from "./routes/categories";
import chat from "./routes/chat";
import digests from "./routes/digests";
import email_webhook from "./routes/email-webhook";
import goals from "./routes/goals";
import import_csv from "./routes/import-csv";
import people from "./routes/people";
import projections from "./routes/projections";
import quick_add from "./routes/quick-add";
import rules from "./routes/rules";
import transactions from "./routes/transactions";
import upload from "./routes/upload";
import onboarding from "./routes/onboarding";
import dataExport from "./routes/export";
import { AppEnv } from "./types";

var app = new Hono<AppEnv>();
var DEV_ORIGINS = ["http://localhost:5173", "http://localhost:4173"];
app.use("*", logger());
app.use("*", secureHeaders());
app.use(
  "*",
  cors({
    origin: (origin, c) => [...DEV_ORIGINS, ...parseAllowedOrigins(c.env.FRONTEND_ORIGIN)].includes(origin) ? origin : null,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"]
  })
);
app.use("/api/*", requireAuth);
var CACHE_INVALIDATE_PREFIXES = [
  "/api/budgets",
  "/api/categories",
  "/api/accounts",
  "/api/goals",
  "/api/buckets",
  "/api/people",
  "/api/rules",
  "/api/assumptions",
  "/api/onboarding"
];
app.use("/api/*", async (c, next) => {
  await next();
  if (
    ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) &&
    c.res.status < 400 &&
    CACHE_INVALIDATE_PREFIXES.some((p) => c.req.path.startsWith(p))
  ) {
    const uid = c.get("userId");
    if (uid) invalidateUserCache(uid);
  }
});
app.use("/health/db", requireAuth);
app.get("/health", (c) => c.json({ status: "ok", timestamp: (new Date()).toISOString() }));
app.get("/health/db", async (c) => {
  const supabase = getSupabase(c.env);
  const tables = ["transactions", "budgets", "rules", "assumptions", "escalation_rules", "adjustments", "buckets", "bucket_transactions", "goals", "alerts", "digests", "deleted_transactions", "categories", "accounts"];
  const results = {};
  for (const table of tables) {
    const { error, count } = await supabase.from(table).select("*", { count: "exact", head: true });
    results[table] = error ? { ok: false, error: error.message } : { ok: true, count: count ?? 0 };
  }
  const allOk = Object.values(results).every((r) => r.ok);
  return c.json({ connected: allOk, tables: results }, allOk ? 200 : 500);
});
app.route("/api/auth", auth);
app.route("/api/chat", chat);
app.route("/api/upload", upload);
app.route("/api/transactions", transactions);
app.route("/api/budgets", budgets);
app.route("/api/people", people);
app.route("/api/import-csv", import_csv);
app.route("/api/email-webhook", email_webhook);
app.route("/api/quick-add", quick_add);
app.route("/api/projections", projections);
app.route("/api/buckets", buckets);
app.route("/api/goals", goals);
app.route("/api/actuals", actuals);
app.route("/api/alerts", alerts);
app.route("/api/digests", digests);
app.route("/api/rules", rules);
app.route("/api/categories", categories);
app.route("/api/accounts", accounts);
app.route("/api/assumptions", assumptions);
app.route("/api/onboarding", onboarding);
app.route("/api/export", dataExport);
async function runWeeklyInsights(env2) {
  try {
    const supabase = getSupabase(env2);
    const { data: profiles, error } = await supabase.from("user_profiles").select("id");
    if (!error && profiles) {
      for (const p of profiles) {
        try {
          await generateAndStoreDigest(supabase, new Date(), p.id);
        } catch (uErr) {
          console.error(`Scheduled insights failed for user ${p.id}:`, uErr);
        }
      }
    }
  } catch (err) {
    console.error("Scheduled insights run failed:", err);
  }
}
export default {
  fetch: app.fetch,
  scheduled(_controller, env2, ctx) {
    ctx.waitUntil(runWeeklyInsights(env2));
}
};
