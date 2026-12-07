import { Hono } from "hono";
import { authConfigured } from "../lib/auth";
import { getSupabase } from "../lib/supabase";

var auth = new Hono();
var warnedNoLimiter = false;
var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

auth.post("/login", async (c) => {
  if (!authConfigured(c.env)) return c.json({ error: "Auth is not configured" }, 503);

  const limiter = c.env.LOGIN_LIMITER;
  if (limiter) {
    const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
    const { success } = await limiter.limit({ key: `login:${ip}` });
    if (!success) return c.json({ error: "Too many attempts. Try again in a minute." }, 429);
  } else if (!warnedNoLimiter) {
    warnedNoLimiter = true;
    console.warn("LOGIN_LIMITER binding is absent: login rate limiting is disabled");
  }

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body" }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !EMAIL_REGEX.test(email)) {
    return c.json({ error: "A valid email address is required" }, 400);
  }
  if (!password) {
    return c.json({ error: "Password is required" }, 400);
  }

  const supabase = getSupabase(c.env);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error || !data.session) {
    return c.json({ error: error?.message || "Invalid email or password" }, 401);
  }

  // Check onboarding status
  const { data: profile } = await supabase
    .from("user_profiles")
    .select("onboarding_completed, currency, currency_symbol, timezone")
    .eq("id", data.user.id)
    .maybeSingle();

  const expiresAt = data.session.expires_at
    ? new Date(data.session.expires_at * 1000).toISOString()
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  return c.json({
    token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: expiresAt,
    user: {
      id: data.user.id,
      email: data.user.email,
      onboarding_completed: profile?.onboarding_completed ?? false,
      currency: profile?.currency ?? "PKR",
      currency_symbol: profile?.currency_symbol ?? "₨",
      timezone: profile?.timezone ?? "Asia/Karachi",
    },
  });
});

auth.post("/register", async (c) => {
  if (!authConfigured(c.env)) return c.json({ error: "Auth is not configured" }, 503);

  const limiter = c.env.LOGIN_LIMITER;
  if (limiter) {
    const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
    const { success } = await limiter.limit({ key: `register:${ip}` });
    if (!success) return c.json({ error: "Too many attempts. Try again in a minute." }, 429);
  }

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body" }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !EMAIL_REGEX.test(email)) {
    return c.json({ error: "A valid email address is required" }, 400);
  }
  if (!password || password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters long" }, 400);
  }

  const supabase = getSupabase(c.env);
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
  });

  if (error || !data.user) {
    return c.json({ error: error?.message || "Registration failed" }, 400);
  }

  // Create initial user_profiles entry
  await supabase.from("user_profiles").upsert({
    id: data.user.id,
    email: data.user.email,
    onboarding_completed: false,
    created_at: new Date().toISOString(),
  });

  // If session is returned immediately (email confirmations disabled or auto-confirmed)
  if (data.session) {
    const expiresAt = data.session.expires_at
      ? new Date(data.session.expires_at * 1000).toISOString()
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    return c.json({
      status: "signed_in",
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: expiresAt,
      user: {
        id: data.user.id,
        email: data.user.email,
        onboarding_completed: false,
      },
    }, 201);
  }

  // Email confirmation is required by Supabase settings
  return c.json({
    status: "confirmation_required",
    message: "Registration successful! Please check your email inbox to confirm your account.",
    user: {
      id: data.user.id,
      email: data.user.email,
      onboarding_completed: false,
    },
  }, 201);
});

auth.post("/forgot-password", async (c) => {
  if (!authConfigured(c.env)) return c.json({ error: "Auth is not configured" }, 503);

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body" }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || !EMAIL_REGEX.test(email)) {
    return c.json({ error: "A valid email address is required" }, 400);
  }

  const supabase = getSupabase(c.env);
  await supabase.auth.resetPasswordForEmail(email);

  return c.json({
    success: true,
    message: "If that email is registered, a password reset link has been sent.",
  });
});

auth.get("/me", async (c) => {
  const userId = c.get("userId");
  const userEmail = c.get("userEmail");
  const db = c.get("db") ?? getSupabase(c.env);

  let profile = null;
  try {
    const { data } = await db
      .from("user_profiles")
      .select("display_name, currency, currency_symbol, timezone, onboarding_completed")
      .eq("id", userId)
      .maybeSingle();
    profile = data;
  } catch {}

  return c.json({
    ok: true,
    user: {
      id: userId,
      email: userEmail,
      display_name: profile?.display_name ?? null,
      currency: profile?.currency ?? "PKR",
      currency_symbol: profile?.currency_symbol ?? "₨",
      timezone: profile?.timezone ?? "Asia/Karachi",
      onboarding_completed: profile?.onboarding_completed ?? false,
    },
  });
});

export default auth;
