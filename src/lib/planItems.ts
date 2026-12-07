import { isMissingColumnError } from "./kinds";
import { MAX_REPEAT_EVERY, effectiveRepeat, repeatWrite } from "./repeat";

var MAX_LABEL_LEN = 80;
export const MAX_PLAN_CATEGORY_LEN = 60;
var MAX_PLAN_VALUE = 1e10;
var MAX_ESCALATION_PCT = 2;
var bad = (error) => ({ ok: false, status: 400, error });
var TYPES = ["income", "cost", "reference"];
function normalizeMonth(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(0[1-9]|1[0-2])(?:-01)?$/.exec(value.trim());
  return m ? `${m[1]}-${m[2]}-01` : null;
}
function parseMonthField(name, value) {
  if (value === null || value === "") return { ok: true, value: null };
  const month = normalizeMonth(value);
  if (!month) return bad(`${name} must be a month like 2026-08 or 2026-08-01`);
  return { ok: true, value: month };
}
export function parseAmount(value) {
  if (typeof value === "string" && value.trim() === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < MAX_PLAN_VALUE ? n : null;
}
function slugFromLabel(label2) {
  const slug = label2.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50).replace(/_+$/g, "");
  return slug || "item";
}
export function generateKey(label2, taken) {
  const base = slugFromLabel(label2);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
var KEY_PATTERN = /^[a-z0-9][a-z0-9_]{0,59}$/;
var MAX_SPEND_CATEGORIES = 15;
export function parsePlanFields(body, existing) {
  const fields = {};
  let key;
  if (body.key !== void 0 && body.key !== null && body.key !== "") {
    if (typeof body.key !== "string" || !KEY_PATTERN.test(body.key.trim())) {
      return bad("key must be lowercase letters, digits and underscores (max 60 characters)");
    }
    key = body.key.trim();
  }
  if (body.label !== void 0) {
    const label2 = typeof body.label === "string" ? body.label.trim() : "";
    if (label2.length < 1 || label2.length > MAX_LABEL_LEN) return bad(`label must be 1 to ${MAX_LABEL_LEN} characters`);
    fields.label = label2;
  } else if (!existing) {
    return bad(`label is required (1 to ${MAX_LABEL_LEN} characters)`);
  }
  if (body.value !== void 0) {
    const value = parseAmount(body.value);
    if (value === null) return bad(`value must be a number from 0 to below ${MAX_PLAN_VALUE}`);
    fields.value = value;
  } else if (!existing) {
    return bad("value is required");
  }
  if (body.assumption_type !== void 0) {
    if (typeof body.assumption_type !== "string" || !TYPES.includes(body.assumption_type)) {
      return bad("assumption_type must be 'income', 'cost' or 'reference'");
    }
    fields.assumption_type = body.assumption_type;
  }
  if (body.is_recurring !== void 0) {
    if (typeof body.is_recurring !== "boolean") return bad("is_recurring must be true or false");
    fields.is_recurring = body.is_recurring;
  }
  let requestedRepeat;
  if (body.repeat_every_months !== void 0) {
    const n = typeof body.repeat_every_months === "number" ? body.repeat_every_months : typeof body.repeat_every_months === "string" && body.repeat_every_months.trim() !== "" ? Number(body.repeat_every_months) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT_EVERY) return bad(`repeat_every_months must be a whole number from 1 to ${MAX_REPEAT_EVERY}`);
    requestedRepeat = n;
  } else if (body.recurrence !== void 0) {
    if (body.recurrence !== "monthly" && body.recurrence !== "yearly") return bad("recurrence must be 'monthly' or 'yearly'");
    requestedRepeat = body.recurrence === "yearly" ? 12 : 1;
  }
  if (body.category !== void 0) {
    const category = typeof body.category === "string" ? body.category.trim() : "";
    if (category.length < 1 || category.length > MAX_PLAN_CATEGORY_LEN) return bad(`category must be 1 to ${MAX_PLAN_CATEGORY_LEN} characters`);
    fields.category = category;
  }
  if (body.spend_categories !== void 0) {
    const raw2 = body.spend_categories === null ? [] : body.spend_categories;
    if (!Array.isArray(raw2)) return bad("spend_categories must be a list of category names");
    if (raw2.length > MAX_SPEND_CATEGORIES) return bad(`spend_categories can list at most ${MAX_SPEND_CATEGORIES} categories`);
    const seen = new Set();
    const names = [];
    for (const entry of raw2) {
      const name = typeof entry === "string" ? entry.trim() : "";
      if (name.length < 1 || name.length > MAX_PLAN_CATEGORY_LEN) return bad(`each spending category must be 1 to ${MAX_PLAN_CATEGORY_LEN} characters`);
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      names.push(name);
    }
    const type = fields.assumption_type ?? existing?.assumption_type ?? "cost";
    if (names.length > 0 && type !== "cost") return bad("Only cost items can cover spending categories");
    fields.spend_categories = names;
  }
  if (body.paid_from_bucket !== void 0) {
    if (body.paid_from_bucket === null || body.paid_from_bucket === "") {
      fields.paid_from_bucket = null;
    } else {
      const fund = typeof body.paid_from_bucket === "string" ? body.paid_from_bucket.trim() : "";
      if (fund.length < 1 || fund.length > MAX_PLAN_CATEGORY_LEN) return bad(`paid_from_bucket must be a fund name of 1 to ${MAX_PLAN_CATEGORY_LEN} characters`);
      const type = fields.assumption_type ?? existing?.assumption_type ?? "cost";
      if (type !== "cost") return bad("Only cost items can be paid from a fund");
      fields.paid_from_bucket = fund;
    }
  }
  if (body.into_bucket !== void 0) {
    if (body.into_bucket === null || body.into_bucket === "") {
      fields.into_bucket = null;
    } else {
      const fund = typeof body.into_bucket === "string" ? body.into_bucket.trim() : "";
      if (fund.length < 1 || fund.length > MAX_PLAN_CATEGORY_LEN) return bad(`into_bucket must be a fund name of 1 to ${MAX_PLAN_CATEGORY_LEN} characters`);
      const type = fields.assumption_type ?? existing?.assumption_type ?? "cost";
      if (type !== "cost") return bad("Only cost items can be a saving into a fund");
      fields.into_bucket = fund;
    }
  }
  if (fields.into_bucket && fields.paid_from_bucket) {
    return bad("An item is either an expense paid from a fund or a saving into a fund, not both");
  }
  if (fields.into_bucket && fields.paid_from_bucket === void 0 && existing?.paid_from_bucket) fields.paid_from_bucket = null;
  if (fields.paid_from_bucket && fields.into_bucket === void 0 && existing?.into_bucket) fields.into_bucket = null;
  if (body.start_month !== void 0) {
    const start2 = parseMonthField("start_month", body.start_month);
    if (!start2.ok) return start2;
    fields.start_month = start2.value;
  }
  if (body.end_month !== void 0) {
    const end2 = parseMonthField("end_month", body.end_month);
    if (!end2.ok) return end2;
    fields.end_month = end2.value;
  }
  const isRecurring = fields.is_recurring ?? existing?.is_recurring ?? true;
  const start = fields.start_month !== void 0 ? fields.start_month : existing?.start_month ?? null;
  let end = fields.end_month !== void 0 ? fields.end_month : existing?.end_month ?? null;
  if (!isRecurring) {
    if (fields.end_month) return bad("A one-off happens in a single month, so it has no end_month");
    if (end !== null) {
      fields.end_month = null;
      end = null;
    }
    const touched = !existing || body.is_recurring !== void 0 || body.start_month !== void 0;
    if (touched && start === null) return bad("A one-off needs a start_month (the month it happens)");
  }
  if (start !== null && end !== null && end < start) return bad("end_month cannot be before start_month");
  const currentRepeat = effectiveRepeat(existing);
  if (!isRecurring) {
    if (requestedRepeat !== void 0 && requestedRepeat > 1) return bad("A one-off cannot repeat; choose a repeat or One-off");
    if (currentRepeat > 1) Object.assign(fields, repeatWrite(1, existing));
  } else {
    const newRepeat = requestedRepeat ?? currentRepeat;
    if (newRepeat > 1) {
      const type = fields.assumption_type ?? existing?.assumption_type ?? "cost";
      if (type === "reference") return bad("Balances and targets do not repeat");
      if (start === null) return bad(`An item that repeats every ${newRepeat} months needs a start_month (the first month; it repeats from there)`);
    }
    if (requestedRepeat !== void 0) Object.assign(fields, repeatWrite(requestedRepeat, existing));
  }
  return { ok: true, value: { key, fields } };
}
export function parseEscalationInput(body) {
  const pct = typeof body.escalation_pct === "number" || typeof body.escalation_pct === "string" && body.escalation_pct.trim() !== "" ? Number(body.escalation_pct) : NaN;
  if (!Number.isFinite(pct) || pct <= 0 || pct > MAX_ESCALATION_PCT) {
    return bad(`escalation_pct must be a fraction above 0 and at most ${MAX_ESCALATION_PCT} (0.07 means 7%)`);
  }
  const month = typeof body.trigger_month === "number" || typeof body.trigger_month === "string" && body.trigger_month.trim() !== "" ? Number(body.trigger_month) : NaN;
  if (!Number.isInteger(month) || month < 1 || month > 12) return bad("trigger_month must be a whole number from 1 to 12");
  let start = null;
  if (body.start_month !== void 0) {
    const parsed = parseMonthField("start_month", body.start_month);
    if (!parsed.ok) return parsed;
    start = parsed.value;
  }
  return { ok: true, value: { escalation_pct: pct, trigger_month: month, start_month: start } };
}
var TYPE_ORDER = { income: 0, cost: 1, reference: 2 };
export async function loadLinkedGoals(supabase) {
  const out = new Map();
  try {
    const { data, error } = await supabase.from("goals").select("name, funds_assumption_key");
    if (error) {
      if (!isMissingColumnError(error)) console.warn("Plan items: could not read goals");
      return out;
    }
    for (const g of data ?? []) {
      if (!g.funds_assumption_key) continue;
      const list = out.get(g.funds_assumption_key) ?? [];
      list.push(g.name);
      out.set(g.funds_assumption_key, list);
    }
  } catch {
  }
  return out;
}
export async function listPlanItems(supabase) {
  const [assumptions2, rules2, adjustments, goals2] = await Promise.all([
    supabase.from("assumptions").select("*"),
    supabase.from("escalation_rules").select("*").order("created_at"),
    supabase.from("adjustments").select("*").order("start_month"),
    loadLinkedGoals(supabase)
  ]);
  if (assumptions2.error || rules2.error || adjustments.error) {
    console.error("Plan items read error:", assumptions2.error ?? rules2.error ?? adjustments.error);
    return { ok: false, status: 500, error: "Failed to fetch plan items" };
  }
  const rulesByKey = new Map();
  for (const r of rules2.data ?? []) {
    const list = rulesByKey.get(r.assumption_key) ?? [];
    list.push(r);
    rulesByKey.set(r.assumption_key, list);
  }
  const adjByKey = new Map();
  for (const a of adjustments.data ?? []) {
    const list = adjByKey.get(a.assumption_key) ?? [];
    list.push(a);
    adjByKey.set(a.assumption_key, list);
  }
  const items = (assumptions2.data ?? []).map((a) => {
    const itemRules = rulesByKey.get(a.key) ?? [];
    const first = itemRules[0];
    return {
      key: a.key,
      label: a.label,
      value: Number(a.value),
      category: a.category,
      assumption_type: a.assumption_type ?? "cost",
      is_recurring: a.is_recurring !== false,
      start_month: a.start_month,
      end_month: a.end_month ?? null,
      escalation: first ? { escalation_pct: Number(first.escalation_pct), trigger_month: first.trigger_month, start_month: first.start_month } : null,
      escalation_count: itemRules.length,
      adjustments: (adjByKey.get(a.key) ?? []).map((adj) => ({
        ...adj.id ? { id: adj.id } : {},
        mode: adj.mode,
        value: adj.value === null || adj.value === void 0 ? null : Number(adj.value),
        start_month: adj.start_month,
        end_month: adj.end_month,
        reason: adj.reason ?? null
      })),
      linked_goals: goals2.get(a.key) ?? [],
      spend_categories: Array.isArray(a.spend_categories) ? a.spend_categories : [],
      paid_from_bucket: a.paid_from_bucket ?? null,
      recurrence: effectiveRepeat(a) === 12 ? "yearly" : "monthly",
      repeat_every_months: effectiveRepeat(a),
      into_bucket: a.into_bucket ?? null
    };
  });
  items.sort(
    (x, y) => (TYPE_ORDER[x.assumption_type] ?? 9) - (TYPE_ORDER[y.assumption_type] ?? 9) || (x.start_month ?? "").localeCompare(y.start_month ?? "") || x.label.localeCompare(y.label, void 0, { sensitivity: "base" })
  );
  return { ok: true, value: items };
}
