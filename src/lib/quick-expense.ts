import { matchOwnAccounts } from "./accounts";
import { collapseWhitespace, redactNumbers } from "./email-alert";
import { DEFAULT_INCOME_CATEGORY, TRANSFER_CATEGORY, isTxKind } from "./kinds";
import { karachiToday } from "./months";
import { pickRule } from "./rules";

export const MAX_QUICK_TEXT_CHARS = 500;
export const MAX_QUICK_SOURCE_TEXT_CHARS = 300;
var DEFAULT_QUICK_MERCHANT = "Quick add";
function numberOrNull2(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}
function stringOrNull2(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
export function parseQuickExtraction(rawText) {
  const cleaned = rawText.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Extraction is not a JSON object");
  }
  const o = parsed;
  return {
    kind: isTxKind(o.kind) ? o.kind : "expense",
    amount: numberOrNull2(o.amount),
    merchant: stringOrNull2(o.merchant),
    counterparty: stringOrNull2(o.counterparty),
    category: stringOrNull2(o.category),
    category_confidence: o.category_confidence === "high" ? "high" : "low",
    date: stringOrNull2(o.date),
    note: stringOrNull2(o.note),
    reason: stringOrNull2(o.reason) ?? ""
  };
}
export function sanitizeQuickText(text5) {
  return redactNumbers(collapseWhitespace(text5));
}
function isRealIsoDate2(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function cleanText(value, max) {
  return value ? redactNumbers(value.replace(/\s+/g, " ").trim()).slice(0, max) : "";
}
function formatPkr(amount) {
  const rounded = Math.round(amount * 100) / 100;
  const text5 = Math.abs(rounded).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return `${rounded < 0 ? "-" : ""}PKR ${text5}`;
}
export function quickSummary(row) {
  if (row.kind === "transfer") return `${formatPkr(row.amount)} \xB7 ${row.merchant.replace(/^Transfer (?=to |from )/i, "")}`;
  return `${formatPkr(row.amount)} \xB7 ${row.merchant} \xB7 ${row.category}`;
}
function quickMessage(kind, summary) {
  return `Added ${kind === "expense" ? "" : `${kind} `}${summary}`;
}
var NEEDS_AMOUNT_MESSAGE = `I couldn't find an amount. Try something like "500 lunch".`;
var AMOUNT_TOO_LARGE_MESSAGE = "That amount looks too large. Check it and try again.";
function transferMerchant(from, to, spoken) {
  if (from && to) return `Transfer from ${from.name} to ${to.name}`;
  if (to) return `Transfer to ${to.name}`;
  if (from) return `Transfer from ${from.name}`;
  return spoken ? `Transfer ${spoken}`.slice(0, 120) : "Transfer";
}
export function decideQuickExpense(e, ctx) {
  if (e.amount === null || !Number.isFinite(e.amount) || e.amount <= 0) {
    return { status: "needs_amount", message: NEEDS_AMOUNT_MESSAGE };
  }
  const amount = Math.round(e.amount * 100) / 100;
  if (amount <= 0) return { status: "needs_amount", message: NEEDS_AMOUNT_MESSAGE };
  if (amount >= 1e9) return { status: "needs_amount", message: AMOUNT_TOO_LARGE_MESSAGE };
  const kind = e.kind;
  const accounts = ctx.accounts ?? [];
  const spokenMerchant = cleanText(e.merchant, 120);
  const spokenCounterparty = cleanText(e.counterparty, 120);
  const parsedMerchant = kind === "income" ? spokenCounterparty || spokenMerchant : spokenMerchant;
  let merchant;
  let merchantDefaulted = false;
  let accountId = null;
  let counterpartyId = null;
  if (kind === "transfer") {
    const named = matchOwnAccounts(accounts, [spokenCounterparty, spokenMerchant]);
    const mentioned = matchOwnAccounts(accounts, [ctx.sourceText, e.note]);
    const to = named[0] ?? (mentioned.length === 1 ? mentioned[0] : null);
    const from = [...named, ...mentioned].find((a) => a.id !== to?.id) ?? null;
    accountId = from?.id ?? null;
    counterpartyId = to?.id ?? null;
    merchant = transferMerchant(from, to, to || from ? "" : spokenCounterparty || spokenMerchant);
  } else {
    merchantDefaulted = parsedMerchant === "";
    merchant = merchantDefaulted ? DEFAULT_QUICK_MERCHANT : parsedMerchant;
  }
  const explicit = ctx.explicitCategory ? ctx.explicitCategory.trim().slice(0, 60) : "";
  const modelCategory = e.category_confidence === "high" && e.category ? e.category.trim() : "";
  let category;
  let category_source;
  if (kind === "transfer") {
    category = TRANSFER_CATEGORY;
    category_source = "fixed";
  } else if (kind === "income") {
    const list = ctx.incomeCategories ?? [];
    const pick = (name) => name ? list.find((k) => k.toLowerCase() === name.toLowerCase()) ?? null : null;
    const fromModel = pick(e.category ? e.category.trim() : "");
    const fromExplicit = pick(explicit);
    category = fromExplicit ?? fromModel ?? DEFAULT_INCOME_CATEGORY;
    category_source = fromExplicit ? "explicit" : fromModel ? "model" : "uncategorized";
  } else {
    const fromRule = pickRule(ctx.rules, merchant)?.category ?? null;
    const fromModel = modelCategory ? ctx.knownCategories.find((k) => k.toLowerCase() === modelCategory.toLowerCase()) ?? null : null;
    category = explicit || fromRule || fromModel || "Uncategorized";
    category_source = explicit ? "explicit" : fromRule ? "rule" : fromModel ? "model" : "uncategorized";
  }
  const today = karachiToday(ctx.now);
  const date = e.date && isRealIsoDate2(e.date) && e.date <= today ? e.date : today;
  const note = cleanText(e.note, 500) || null;
  const draft = { amount, merchant, category, date, note, kind, account_id: accountId, counterparty_account_id: counterpartyId };
  const summary = quickSummary(draft);
  return {
    status: "ready",
    draft,
    merchant_raw: kind === "expense" && !merchantDefaulted ? parsedMerchant : null,
    merchant_defaulted: merchantDefaulted,
    category_source,
    summary,
    message: quickMessage(kind, summary)
  };
}
export function structuredToExtraction(input) {
  return {
    kind: input.kind ?? "expense",
    amount: input.amount,
    merchant: input.merchant,
    counterparty: input.counterparty ?? null,
    category: null,
    category_confidence: "low",
    date: input.date,
    note: input.note,
    reason: "Structured input"
  };
}
