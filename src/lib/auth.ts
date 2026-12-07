import { Context, Next } from "hono";
import { AppEnv } from "../types";
import { getSupabase } from "./supabase";

export const WRONG_PASSWORD_DELAY_MS = 700;
var encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  const subtle = crypto.subtle;
  if (typeof (subtle as any).timingSafeEqual === "function") {
    return (subtle as any).timingSafeEqual(ha, hb);
  }
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

export function authConfigured(env: any): boolean {
  return Boolean(env.SUPABASE_URL) && Boolean(env.SUPABASE_KEY);
}

export function extractBearerToken(header?: string): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function isPublicApiPath(method: string, path: string): boolean {
  const p = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (p === "/api/email-webhook") return true;
  if (method === "POST" && p === "/api/quick-add") return true;
  if (method === "POST" && p === "/api/auth/login") return true;
  if (method === "POST" && p === "/api/auth/register") return true;
  if (method === "POST" && p === "/api/auth/forgot-password") return true;
  return false;
}

export const requireAuth = async (c: Context<AppEnv>, next: Next) => {
  if (isPublicApiPath(c.req.method, c.req.path)) return next();
  if (!authConfigured(c.env)) return c.json({ error: "Auth is not configured" }, 503);

  const token = extractBearerToken(c.req.header("Authorization"));
  if (!token) return c.json({ error: "Unauthorized" }, 401);

  try {
    const supabase = getSupabase(c.env);
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error || !user) {
      return c.json({ error: "Unauthorized: Invalid or expired session" }, 401);
    }

    // Set trusted context on Hono request
    c.set("userId", user.id);
    c.set("userEmail", user.email);
    c.set("token", token);
    c.set("db", getSupabase(c.env, token));

    return next();
  } catch (err) {
    console.error("Auth validation error:", err);
    return c.json({ error: "Unauthorized" }, 401);
  }
};

export function parseAllowedOrigins(raw?: string): string[] {
  return (raw ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
}
