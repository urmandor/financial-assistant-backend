import type { DataDomain } from "./chatTypes";
import { loadProjectionInputs } from "./projection";
import { getCachedUserMetadata, setCachedUserMetadata } from "./userCache";

interface UserMetadata {
  budgets: any[];
  assumptions: any[];
  escalationRules: any[];
  adjustments: any[];
  buckets: any[];
  goalRows: any[];
  rules: any[];
  accounts: any[];
  categoryRows: any[];
  people: any[];
}

async function rows(query) {
  try {
    const { data, error } = await query;
    return error ? [] : data ?? [];
  } catch {
    return [];
  }
}

let chatContextRpcAvailable: boolean | null = null;

async function tryLoadChatContextRpc(
  supabase: any,
  month: { from: string; toExclusive: string },
  domains?: Set<DataDomain>
): Promise<any | null> {
  if (chatContextRpcAvailable === false) return null;
  try {
    const { data, error } = await supabase.rpc("get_chat_context", {
      p_from: month.from,
      p_to_exclusive: month.toExclusive,
      p_domains: domains ? [...domains] : null,
    });
    if (error) {
      // PGRST202 / 42883 = RPC not installed yet; cache miss-flag for this isolate
      if (error.code === "PGRST202" || error.code === "42883" || /get_chat_context/i.test(error.message ?? "")) {
        chatContextRpcAvailable = false;
      }
      return null;
    }
    if (data && typeof data === "object") {
      chatContextRpcAvailable = true;
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function loadChatData(
  supabase,
  month: { from: string; toExclusive: string },
  userId?: string,
  domains?: Set<DataDomain>
) {
  const wantAll = !domains;
  const needTx = wantAll || domains.has("transactions");
  const needMonthTx = needTx || domains.has("budgets");
  const needPeopleTx = wantAll || domains.has("people") || domains.has("transactions");
  const needUncategorized = wantAll || domains.has("categories") || domains.has("transactions");
  const needAlerts = wantAll || domains.has("alerts");

  const cachedMeta = userId ? getCachedUserMetadata<UserMetadata>(userId) : null;

  // Cold cache path: try single-subrequest Supabase RPC first if installed
  if (!cachedMeta) {
    const rpcData = await tryLoadChatContextRpc(supabase, month, domains);
    if (rpcData) {
      const meta: UserMetadata = {
        budgets: rpcData.budgets ?? [],
        assumptions: rpcData.assumptions ?? [],
        escalationRules: rpcData.escalationRules ?? [],
        adjustments: rpcData.adjustments ?? [],
        buckets: rpcData.buckets ?? [],
        goalRows: rpcData.goalRows ?? [],
        rules: rpcData.rules ?? [],
        accounts: rpcData.accounts ?? [],
        categoryRows: rpcData.categoryRows ?? [],
        people: rpcData.people ?? [],
      };
      if (userId) {
        setCachedUserMetadata(userId, meta);
      }
      return {
        transactionsError: null,
        data: {
          transactions: needTx ? (rpcData.transactions ?? []) : [],
          ...meta,
          taggedRows: needPeopleTx ? (rpcData.taggedRows ?? []) : [],
          alerts: needAlerts ? (rpcData.alerts ?? []) : [],
          uncategorized: needUncategorized ? (rpcData.uncategorized ?? []) : [],
          monthTransactions: needMonthTx ? (rpcData.monthTransactions ?? []) : [],
        },
      };
    }
  }

  const recentPromise = needTx
    ? supabase.from("transactions").select("*").order("date", { ascending: false }).limit(25)
    : Promise.resolve({ data: [], error: null });
  const taggedPromise = needPeopleTx
    ? rows(supabase.from("transactions").select("amount, kind, person, date").not("person", "is", null).limit(200))
    : Promise.resolve([]);
  const alertsPromise = needAlerts
    ? rows(supabase.from("alerts").select("*").eq("status", "active").limit(10))
    : Promise.resolve([]);
  const uncategorizedPromise = needUncategorized
    ? rows(supabase.from("transactions").select("*").in("category", ["Uncategorized", "Other"]).order("date", { ascending: false }).limit(30))
    : Promise.resolve([]);
  const monthTxPromise = needMonthTx
    ? rows(
        supabase
          .from("transactions")
          .select("amount, merchant, category, date, kind, person")
          .gte("date", month.from)
          .lt("date", month.toExclusive)
          .order("date", { ascending: false })
          .limit(300)
      )
    : Promise.resolve([]);

  if (cachedMeta) {
    const [recentRes, taggedRows, alerts2, uncategorized, monthTransactions] = await Promise.all([
      recentPromise,
      taggedPromise,
      alertsPromise,
      uncategorizedPromise,
      monthTxPromise,
    ]);
    return {
      transactionsError: recentRes.error,
      data: {
        transactions: recentRes.data ?? [],
        ...cachedMeta,
        taggedRows,
        alerts: alerts2,
        uncategorized,
        monthTransactions,
      },
    };
  }

  const [
    recentRes,
    budgets2,
    assumptions2,
    escalationRules,
    adjustments,
    buckets2,
    goalRows,
    rules2,
    accounts,
    categoryRows,
    people2,
    taggedRows,
    alerts2,
    uncategorized,
    monthTransactions,
  ] = await Promise.all([
    recentPromise,
    rows(supabase.from("budgets").select("*")),
    rows(supabase.from("assumptions").select("*").order("category")),
    rows(supabase.from("escalation_rules").select("*")),
    rows(supabase.from("adjustments").select("*")),
    rows(supabase.from("buckets").select("*").order("name")),
    rows(supabase.from("goals").select("*")),
    rows(supabase.from("rules").select("*").order("category").order("merchant_pattern")),
    rows(supabase.from("accounts").select("*").order("name")),
    rows(supabase.from("categories").select("*")),
    rows(supabase.from("people").select("*").order("name")),
    taggedPromise,
    alertsPromise,
    uncategorizedPromise,
    monthTxPromise,
  ]);

  const meta: UserMetadata = {
    budgets: budgets2,
    assumptions: assumptions2,
    escalationRules,
    adjustments,
    buckets: buckets2,
    goalRows,
    rules: rules2,
    accounts,
    categoryRows,
    people: people2,
  };
  if (userId) {
    setCachedUserMetadata(userId, meta);
  }

  return {
    transactionsError: recentRes.error,
    data: {
      transactions: recentRes.data ?? [],
      ...meta,
      taggedRows,
      alerts: alerts2,
      uncategorized,
      monthTransactions,
    },
  };
}
export function planRowsOf(d) {
  return {
    goals: d.goalRows,
    buckets: d.buckets,
    assumptions: d.assumptions,
    escalationRules: d.escalationRules,
    adjustments: d.adjustments
  };
}
function inputsFromRows(supabase, d, now) {
  return loadProjectionInputs(supabase, now, planRowsOf(d));
}
export function tablesTouchedBy(toolNames) {
  const out = new Set();
  for (const n of toolNames) {
    switch (n) {
      case "set_assumption":
      case "set_category_budget":
        out.add("assumptions");
        break;
      case "remove_assumption":
        out.add("assumptions").add("escalation_rules").add("adjustments").add("goals");
        break;
      case "set_escalation_rule":
      case "remove_escalation_rule":
        out.add("escalation_rules");
        break;
      case "set_adjustment":
      case "remove_adjustment":
        out.add("adjustments");
        break;
      case "set_goal":
      case "remove_goal":
        out.add("goals");
        break;
      case "create_bucket":
      case "contribute_to_bucket":
      case "draw_from_bucket":
      case "set_bucket_balance":
        out.add("buckets");
        break;
      case "delete_bucket":
        out.add("buckets").add("assumptions").add("goals");
        break;
      default:
        break;
    }
  }
  return out;
}
export async function reloadInputs(supabase, base, tables, now) {
  const fresh = { ...base };
  const jobs = [];
  const load = (table, set) => {
    if (tables.has(table)) jobs.push(rows(supabase.from(table).select("*")).then(set));
  };
  load("assumptions", (r) => fresh.assumptions = r);
  load("escalation_rules", (r) => fresh.escalationRules = r);
  load("adjustments", (r) => fresh.adjustments = r);
  load("goals", (r) => fresh.goalRows = r);
  load("buckets", (r) => fresh.buckets = r);
  await Promise.all(jobs);
  return inputsFromRows(supabase, fresh, now);
}
