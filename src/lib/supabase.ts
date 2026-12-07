import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { countingFetch, RequestBudget } from "./requestBudget";

export function getSupabase(
  env2: { SUPABASE_URL: string; SUPABASE_KEY: string },
  tokenOrBudget?: string | RequestBudget,
  budget?: RequestBudget
): SupabaseClient {
  const token = typeof tokenOrBudget === "string" ? tokenOrBudget : undefined;
  const actualBudget = typeof tokenOrBudget === "object" ? tokenOrBudget : budget;

  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  return createClient(env2.SUPABASE_URL, env2.SUPABASE_KEY, {
    auth: { persistSession: false },
    global: {
      headers,
      ...(actualBudget ? { fetch: countingFetch(actualBudget) } : {})
    }
  });
}
