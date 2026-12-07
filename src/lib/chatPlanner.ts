import type {
  DataDomain,
  Intent,
  ResolvedScopeWindow,
  RoutePlan,
  ScopeKind,
  ScopeSpec,
} from "./chatTypes";
import { ThinkingLevel, Type, withModelFallback, withTimeout } from "./gemini";
import { addDays, addMonths, karachiMonthStart, karachiToday } from "./months";

const VALID_INTENTS: Intent[] = [
  "chat",
  "analysis",
  "transaction_op",
  "plan_op",
  "metadata_op",
];

const VALID_DOMAINS: DataDomain[] = [
  "transactions",
  "budgets",
  "plan",
  "buckets",
  "goals",
  "projections",
  "accounts",
  "people",
  "categories",
  "alerts",
];

const VALID_SCOPE_KINDS: ScopeKind[] = [
  "current_month",
  "last_month",
  "last_30_days",
  "month",
  "date_range",
  "recent_only",
];

/**
 * Map 1: Expand data-to-data relationships independently of tool availability.
 */
export const DATA_DEPENDENCIES: Record<DataDomain, DataDomain[]> = {
  budgets: ["plan", "buckets", "transactions"],
  goals: ["plan", "buckets"],
  projections: ["plan", "buckets", "goals"],
  categories: [],
  plan: [],
  buckets: [],
  transactions: [],
  accounts: [],
  people: [],
  alerts: [],
};

/**
 * Map 2: Baseline data domains needed for an intent to answer/validate well.
 */
export const INTENT_DATA_REQUIREMENTS: Record<Intent, DataDomain[]> = {
  chat: [],
  analysis: ["projections", "budgets", "goals"],
  transaction_op: ["transactions", "accounts", "people", "categories"],
  plan_op: ["plan", "buckets", "goals", "categories"],
  metadata_op: ["categories", "accounts", "people", "budgets"],
};

/**
 * Map 3: Mandatory data domains required by a specific tool operation before execution.
 */
export const OPERATION_DATA_REQUIREMENTS: Record<string, DataDomain[]> = {
  get_spending_breakdown: ["transactions"],
  analyze_finances: ["plan", "buckets", "goals", "budgets", "transactions"],
  simulate_plan: ["plan", "buckets", "goals"],
  sum_plan: ["plan", "buckets", "goals"],
  get_projection_summary: ["plan", "buckets", "goals"],
  set_assumption: ["plan", "buckets"],
  remove_assumption: ["plan"],
  set_escalation_rule: ["plan"],
  set_adjustment: ["plan"],
  set_category_budget: ["plan", "categories"],
  log_transaction: ["accounts", "people", "categories"],
  update_transaction: ["people", "categories"],
  tag_transactions: ["people"],
  record_person_transfer: ["people"],
  record_repayment: ["people"],
  set_category_rule: ["people", "categories"],
  create_category: ["categories"],
  rename_category: ["categories"],
  delete_category: ["categories"],
};

function expandDomainClosure(seed: Iterable<DataDomain>): Set<DataDomain> {
  const result = new Set<DataDomain>();
  const queue: DataDomain[] = [...seed];
  while (queue.length > 0) {
    const domain = queue.shift()!;
    if (result.has(domain)) continue;
    result.add(domain);
    for (const dep of DATA_DEPENDENCIES[domain] ?? []) {
      if (!result.has(dep)) queue.push(dep);
    }
  }
  return result;
}

/**
 * Pre-LLM data resolution from classifier RoutePlan (independent of toolset).
 */
export function resolveRequiredData(plan: RoutePlan): Set<DataDomain> {
  const seed = new Set<DataDomain>(plan.requiredData);
  for (const intent of plan.intents) {
    for (const domain of INTENT_DATA_REQUIREMENTS[intent] ?? []) {
      seed.add(domain);
    }
  }
  // Safe baseline if classifier returned empty chat-only domains
  if (seed.size === 0) {
    seed.add("transactions");
    seed.add("budgets");
    seed.add("alerts");
  }
  return expandDomainClosure(seed);
}

/**
 * Post-LLM data resolution for specific chosen tool operations.
 */
export function resolveOperationData(toolNames: string[]): Set<DataDomain> {
  const seed = new Set<DataDomain>();
  for (const name of toolNames) {
    for (const domain of OPERATION_DATA_REQUIREMENTS[name] ?? []) {
      seed.add(domain);
    }
  }
  return expandDomainClosure(seed);
}

const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function resolveScopeWindow(
  scope: ScopeSpec | undefined,
  now: Date = new Date()
): ResolvedScopeWindow {
  const currentMonth = karachiMonthStart(now);
  const today = karachiToday(now);
  const kind: ScopeKind =
    scope && VALID_SCOPE_KINDS.includes(scope.kind) ? scope.kind : "current_month";

  if (kind === "last_month") {
    const lastMonth = addMonths(currentMonth, -1);
    return {
      kind,
      month: lastMonth,
      from: lastMonth,
      toExclusive: currentMonth,
      label: `last month (${lastMonth.slice(0, 7)})`,
    };
  }

  if (kind === "last_30_days") {
    const from = addDays(today, -30);
    return {
      kind,
      month: currentMonth,
      from,
      toExclusive: addDays(today, 1),
      label: `last 30 days (${from} to ${today})`,
    };
  }

  if (kind === "month" && scope?.month && YM_RE.test(scope.month)) {
    const monthStart = `${scope.month}-01`;
    return {
      kind,
      month: monthStart,
      from: monthStart,
      toExclusive: addMonths(monthStart, 1),
      label: `month ${scope.month}`,
    };
  }

  if (
    kind === "date_range" &&
    scope?.from &&
    scope?.to &&
    ISO_DATE_RE.test(scope.from) &&
    ISO_DATE_RE.test(scope.to) &&
    scope.from <= scope.to
  ) {
    return {
      kind,
      month: `${scope.to.slice(0, 7)}-01`,
      from: scope.from,
      toExclusive: addDays(scope.to, 1),
      label: `${scope.from} to ${scope.to}`,
    };
  }

  if (kind === "recent_only") {
    return {
      kind,
      month: currentMonth,
      from: currentMonth,
      toExclusive: addMonths(currentMonth, 1),
      label: "recent transactions",
    };
  }

  return {
    kind: "current_month",
    month: currentMonth,
    from: currentMonth,
    toExclusive: addMonths(currentMonth, 1),
    label: `current month (${currentMonth.slice(0, 7)})`,
  };
}

export function defaultFallbackRoutePlan(): RoutePlan {
  return {
    intents: ["chat", "analysis", "transaction_op", "plan_op", "metadata_op"],
    requiredData: ["transactions", "budgets", "plan", "buckets", "goals", "accounts", "people", "categories", "alerts"],
    scope: { kind: "current_month" },
    requiresClarification: false,
    confidence: 0.5,
  };
}

const CLASSIFIER_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    intents: {
      type: Type.ARRAY,
      items: { type: Type.STRING, enum: VALID_INTENTS, format: "enum" },
    },
    requiredData: {
      type: Type.ARRAY,
      items: { type: Type.STRING, enum: VALID_DOMAINS, format: "enum" },
    },
    scopeKind: {
      type: Type.STRING,
      enum: VALID_SCOPE_KINDS,
      format: "enum",
    },
    scopeMonth: { type: Type.STRING, nullable: true },
    scopeFrom: { type: Type.STRING, nullable: true },
    scopeTo: { type: Type.STRING, nullable: true },
    requiresClarification: { type: Type.BOOLEAN },
    clarificationQuestion: { type: Type.STRING, nullable: true },
    confidence: { type: Type.NUMBER },
  },
  required: [
    "intents",
    "requiredData",
    "scopeKind",
    "scopeMonth",
    "scopeFrom",
    "scopeTo",
    "requiresClarification",
    "clarificationQuestion",
    "confidence",
  ],
};

function buildClassifierPrompt(
  message: string,
  history: Array<{ role: string; content: string }>,
  todayIso: string
): string {
  const recentHistory = history
    .slice(-4)
    .map((t) => `${t.role}: ${t.content.slice(0, 300)}`)
    .join("\n");

  return `You are an intent & data router for a Pakistani personal finance assistant (PKR).
Reference date (today, Asia/Karachi): ${todayIso}.

Classify the user's latest message into a RoutePlan JSON object:
- intents (1 or more):
  - "chat": general Q&A, reading current month summary, alerts, goal progress, or conversational follow-ups with no writes/projections.
  - "analysis": cash-flow projections, what-if affordability simulations ("can I afford", "what if"), plan sums, or person balance summaries.
  - "transaction_op": logging, editing, deleting, undoing, or tagging transactions, or recording person transfers/repayments.
  - "plan_op": creating/updating/removing budgets, plan assumptions, escalation rules, adjustments, goals, or buckets/funds.
  - "metadata_op": creating/renaming/deleting categories, setting/removing merchant rules, managing accounts/cards, or adding people.
- requiredData: which data domains are needed to answer or act ("transactions", "budgets", "plan", "buckets", "goals", "projections", "accounts", "people", "categories", "alerts").
- scopeKind:
  - "current_month" (default)
  - "last_month" (e.g. "last month", "pichlay mahine")
  - "last_30_days"
  - "month" (set scopeMonth to YYYY-MM when a specific month is named)
  - "date_range" (set scopeFrom and scopeTo to YYYY-MM-DD when a custom range is named)
  - "recent_only" (only when editing/deleting a recent transaction by id/name with no period question)
- requiresClarification: true ONLY when the message is genuinely unintelligible or completely lacks an actionable intent even with recent history (e.g. "change it" with no prior context). Do NOT set true just because DB disambiguation might be needed.
- clarificationQuestion: short 1-sentence question if requiresClarification is true, else null.
- confidence: 0.0 to 1.0.

${recentHistory ? `RECENT CONVERSATION:\n${recentHistory}\n\n` : ""}LATEST USER MESSAGE:
${message}`;
}

function sanitizeRoutePlan(raw: any): RoutePlan {
  const intents = Array.isArray(raw?.intents)
    ? raw.intents.filter((i: any): i is Intent => VALID_INTENTS.includes(i))
    : [];
  const requiredData = Array.isArray(raw?.requiredData)
    ? raw.requiredData.filter((d: any): d is DataDomain => VALID_DOMAINS.includes(d))
    : [];

  const kind: ScopeKind = VALID_SCOPE_KINDS.includes(raw?.scopeKind)
    ? raw.scopeKind
    : "current_month";

  const scope: ScopeSpec = { kind };
  if (kind === "month" && typeof raw?.scopeMonth === "string" && YM_RE.test(raw.scopeMonth)) {
    scope.month = raw.scopeMonth;
  }
  if (
    kind === "date_range" &&
    typeof raw?.scopeFrom === "string" &&
    typeof raw?.scopeTo === "string" &&
    ISO_DATE_RE.test(raw.scopeFrom) &&
    ISO_DATE_RE.test(raw.scopeTo)
  ) {
    scope.from = raw.scopeFrom;
    scope.to = raw.scopeTo;
  }

  const confidenceNum = Number(raw?.confidence);
  const confidence = Number.isFinite(confidenceNum)
    ? Math.max(0, Math.min(1, confidenceNum))
    : 0.7;

  return {
    intents: intents.length > 0 ? Array.from(new Set(intents)) : ["chat", "analysis"],
    requiredData: Array.from(new Set(requiredData)),
    scope,
    requiresClarification: Boolean(raw?.requiresClarification),
    clarificationQuestion:
      typeof raw?.clarificationQuestion === "string" && raw.clarificationQuestion.trim()
        ? raw.clarificationQuestion.trim()
        : undefined,
    confidence,
  };
}

const TRIVIAL_GREETING_RE =
  /^(hi|hello|hey|helo|hii+|yo|sup|salam|salaam|assalam[- ]?o[- ]?alaikum|aoa|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|thx|shukriya|ok|okay|cool|great|bye|goodbye)[!.,?\s]*$/i;

export function isTrivialGreeting(message: string): boolean {
  return TRIVIAL_GREETING_RE.test(message.trim());
}

const CLASSIFIER_TIMEOUT_MS = 10000;

export async function classifyChatRoute(
  genai: any,
  message: string,
  history: Array<{ role: string; content: string }>,
  budget: any,
  now: Date = new Date()
): Promise<RoutePlan> {
  // Reserve subrequest budget if already tight
  if (budget && budget.remaining < 8) {
    return defaultFallbackRoutePlan();
  }

  const todayIso = karachiToday(now);
  const prompt = buildClassifierPrompt(message, history, todayIso);

  try {
    // Start at index 2 (gemini-3.5-flash-lite) in MODEL_FALLBACK_CHAIN for low latency
    const response: any = await withTimeout(
      withModelFallback(
        (model: string) =>
          genai.models.generateContent({
            model,
            contents: prompt,
            config: {
              temperature: 0,
              maxOutputTokens: 256,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: "application/json",
              responseSchema: CLASSIFIER_SCHEMA,
            },
          }),
        2,
        budget
      ),
      CLASSIFIER_TIMEOUT_MS
    );
    const parsed = JSON.parse(response.text ?? "{}");
    const routePlan = sanitizeRoutePlan(parsed);
    console.log(JSON.stringify({ stage: "classifier_gemini", intents: routePlan.intents, confidence: routePlan.confidence }));
    return routePlan;
  } catch (err) {
    console.warn("Chat route classifier failed, using safe fallback");
    const fallback = defaultFallbackRoutePlan();
    console.log(JSON.stringify({ stage: "classifier_gemini", fallback: true, routePlan: fallback }));
    return fallback;
  }
}
