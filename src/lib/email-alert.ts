import { matchOwnAccount, matchOwnAccounts, stripGreetingLines } from "./accounts";
import { DEFAULT_INCOME_CATEGORY, TRANSFER_CATEGORY } from "./kinds";
import { addDays, karachiToday } from "./months";
import { pickRule } from "./rules";

export const EMAIL_KINDS = [
  "purchase",
  "cash_withdrawal",
  "transfer_out",
  "bill_payment",
  "refund",
  "payment_received",
  "salary_credit",
  "other_credit",
  "otp",
  "statement",
  "promo",
  "other"
];
var MAX_BODY_CHARS = 2e4;
var MAX_RAW_HTML_CHARS = 5e5;
var NAMED_ENTITIES = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  ndash: "-",
  mdash: "-"
};
function codePointToString(code) {
  if (!Number.isFinite(code) || code < 0 || code > 1114111) return " ";
  return String.fromCodePoint(code);
}
function decodeEntities(text5) {
  return text5.replace(/&#(\d+);/g, (_m, d) => codePointToString(parseInt(d, 10))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => codePointToString(parseInt(h, 16))).replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}
export function collapseWhitespace(text5) {
  return text5.replace(/\r\n?/g, "\n").replace(/[ \t\f\v ]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function stripHtml(html) {
  const stripped = html.slice(0, MAX_RAW_HTML_CHARS).replace(/<!--[\s\S]*?-->/g, " ").replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|tr|div)\s*>/gi, "\n").replace(/<[^>]*>/g, " ");
  return collapseWhitespace(decodeEntities(stripped));
}
var SENSITIVE_NUMBER_RE = /\b\d{4}-\d{2}-\d{2}\b|\d(?:[ \-*]?\d){8,}/g;
var ISO_DATE_RE2 = /^\d{4}-\d{2}-\d{2}$/;
export function redactNumbers(text5) {
  return text5.replace(SENSITIVE_NUMBER_RE, (match3) => {
    if (ISO_DATE_RE2.test(match3)) return match3;
    return `****${match3.replace(/\D/g, "").slice(-4)}`;
  });
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function fallbackMessageId(p) {
  const hash = await sha256Hex(`${p.from}|${p.subject}|${p.receivedAtRaw}|${p.content.slice(0, 200)}`);
  return `hash:${hash}`;
}
function asString(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
export function normalizePayload(raw2) {
  if (!raw2 || typeof raw2 !== "object" || Array.isArray(raw2)) {
    return { ok: false, error: "Payload must be a JSON object" };
  }
  const body = raw2;
  const text5 = asString(body.text) || asString(body.body) || asString(body.message);
  const html = typeof body.html === "string" ? body.html : "";
  const rawContent = text5 || (html ? stripHtml(html) : "");
  if (!rawContent) {
    return { ok: false, error: 'Payload must include a non-empty "text" (or "body"/"message"/"html") field' };
  }
  const receivedAtRaw = asString(body.received_at);
  const parsed = receivedAtRaw ? new Date(receivedAtRaw) : null;
  const receivedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
  const content = redactNumbers(collapseWhitespace(rawContent.slice(0, MAX_RAW_HTML_CHARS))).slice(0, MAX_BODY_CHARS);
  return {
    ok: true,
    payload: {
      messageId: asString(body.message_id) || null,
      from: asString(body.from).slice(0, 300),
      subject: redactNumbers(asString(body.subject)).slice(0, 300),
      receivedAt,
      receivedAtRaw,
      content
    }
  };
}
var KIND_SET = new Set(EMAIL_KINDS);
function numberOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}
function stringOrNull(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
export function parseExtraction(rawText) {
  const cleaned = rawText.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Extraction is not a JSON object");
  }
  const o = parsed;
  const kind = typeof o.kind === "string" && KIND_SET.has(o.kind) ? o.kind : "other";
  const confidence = o.confidence === "high" || o.confidence === "medium" ? o.confidence : "low";
  return {
    is_transaction: o.is_transaction === true,
    kind,
    merchant: stringOrNull(o.merchant),
    merchant_raw: stringOrNull(o.merchant_raw),
    amount: numberOrNull(o.amount),
    currency: stringOrNull(o.currency),
    original_amount: numberOrNull(o.original_amount),
    original_currency: stringOrNull(o.original_currency),
    date: stringOrNull(o.date),
    category: stringOrNull(o.category),
    category_confidence: o.category_confidence === "high" ? "high" : "low",
    account_hint: stringOrNull(o.account_hint),
    counterparty: stringOrNull(o.counterparty),
    confidence,
    reason: stringOrNull(o.reason) ?? ""
  };
}
var ACTIONABLE_KINDS = new Set([
  "purchase",
  "cash_withdrawal",
  "transfer_out",
  "bill_payment",
  "refund",
  "payment_received",
  "salary_credit",
  "other_credit"
]);
var CREDIT_KINDS = new Set(["payment_received", "salary_credit", "other_credit"]);
var PKR_CODES = new Set(["PKR", "RS", "RS.", "RUPEES", "RUPEE"]);
function isPkr(currency) {
  return currency === null || PKR_CODES.has(currency.trim().toUpperCase());
}
function isRealIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function resolveDate(extractedDate, receivedAtDate, now) {
  const reference = karachiToday(receivedAtDate ?? now);
  if (extractedDate && isRealIsoDate(extractedDate) && extractedDate <= addDays(reference, 1)) {
    return extractedDate;
  }
  return reference;
}
function accountLabel(hint) {
  if (!hint) return null;
  const digits = hint.replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `${/account|a\/c|acct/i.test(hint) ? "account" : "card"} ending ${digits.slice(-4)}`;
}
function formatForeign(currency, amount) {
  return `${currency.trim().toUpperCase()} ${amount.toFixed(2)}`;
}
var MAX_SOURCE_TEXT_CHARS = 1500;
export function buildSourceText(p) {
  return p.subject ? `Subject: ${p.subject}

${p.content}` : p.content;
}
function cleanMerchantText(value, max) {
  return value ? redactNumbers(value.replace(/\s+/g, " ").trim()).slice(0, max) : "";
}
function wordsOf(text5) {
  return text5.toLowerCase().match(/\p{L}+/gu) ?? [];
}
function isGrounded(merchant, redactedText) {
  const words = wordsOf(merchant).filter((w) => w.length >= 3);
  if (words.length === 0) return true;
  const tokens = new Set(wordsOf(redactedText));
  const list = [...tokens];
  return words.every((w) => tokens.has(w) || list.some((t) => t.startsWith(w) || t.length >= 3 && w.startsWith(t)));
}
var GENERIC_MERCHANTS = new Set(["atm withdrawal"]);
function resolveAmount(e) {
  let pkrAmount = null;
  let foreignNote = null;
  if (isPkr(e.currency)) {
    pkrAmount = e.amount;
    if (e.original_currency && !isPkr(e.original_currency) && e.original_amount != null && e.original_amount > 0) {
      foreignNote = formatForeign(e.original_currency, e.original_amount);
    }
  } else if (e.original_currency && isPkr(e.original_currency) && e.original_amount != null && e.original_amount > 0) {
    pkrAmount = e.original_amount;
    if (e.amount != null && e.amount > 0) foreignNote = formatForeign(e.currency, e.amount);
  } else {
    return { ok: false, reason: `Amount is in ${e.currency} and no PKR amount is stated` };
  }
  if (pkrAmount == null || !Number.isFinite(pkrAmount) || pkrAmount <= 0) {
    return { ok: false, reason: "Amount is missing or not positive" };
  }
  return { ok: true, magnitude: Math.round(pkrAmount * 100) / 100, foreignNote };
}
function groundedName(value, emailText, max) {
  const cleaned = cleanMerchantText(value, max);
  if (!cleaned) return "";
  return GENERIC_MERCHANTS.has(cleaned.toLowerCase()) || isGrounded(cleaned, emailText) ? cleaned : "";
}
export function decideFromExtraction(e, ctx) {
  const kind = e.kind;
  const base = { kind };
  if (!e.is_transaction || !ACTIONABLE_KINDS.has(kind)) {
    return { ...base, action: "skip", reason: e.reason || `Not a money movement (${kind})` };
  }
  const lowConfidence = { ...base, action: "review", reason: "Low extraction confidence" };
  const accounts = ctx.accounts ?? [];
  const isCredit = CREDIT_KINDS.has(kind);
  const body = stripGreetingLines(ctx.emailText);
  const counterpartyName = groundedName(e.counterparty, ctx.emailText, 120);
  const merchantName = groundedName(e.merchant, ctx.emailText, 120);
  let merchantRaw = cleanMerchantText(e.merchant_raw, 200) || null;
  if (merchantRaw && !isGrounded(merchantRaw, ctx.emailText)) merchantRaw = null;
  const source = matchOwnAccount(accounts, [e.account_hint], { only: "digits" }) ?? matchOwnAccount(accounts, [body], { only: "digits" });
  const otherSide = [
    ...matchOwnAccounts(accounts, [counterpartyName, merchantName, merchantRaw]),
    ...matchOwnAccounts(accounts, [body], { only: "digits" })
  ].find((a) => a.id !== source?.id) ?? null;
  const amount = resolveAmount(e);
  const sourceFor = () => ctx.emailText.slice(0, MAX_SOURCE_TEXT_CHARS);
  const date = resolveDate(e.date, ctx.receivedAtDate, ctx.now ?? new Date());
  const label2 = accountLabel(e.account_hint);
  const noteFor = (foreignNote) => {
    const head2 = `Bank alert${kind === "purchase" ? "" : ` [${kind}]`}${label2 ? ` (${label2})` : ""}`;
    return redactNumbers(foreignNote ? `${head2} | ${foreignNote}` : head2);
  };
  const transfer = (merchant2, from, to, reason) => {
    if (e.confidence === "low") return lowConfidence;
    if (!amount.ok) return { ...base, action: "review", reason: amount.reason };
    return {
      ...base,
      action: "insert",
      category_source: "fixed",
      reason,
      row: {
        merchant: merchant2.slice(0, 120),
        merchant_raw: merchantRaw,
        source_text: sourceFor(),
        amount: amount.magnitude,
        date,
        category: TRANSFER_CATEGORY,
        notes: noteFor(amount.foreignNote),
        kind: "transfer",
        account_id: from?.id ?? null,
        counterparty_account_id: to?.id ?? null
      }
    };
  };
  if (isCredit) {
    if (kind === "payment_received") {
      return transfer(source ? `Payment to ${source.name}` : "Card bill payment", source, otherSide, "Card bill payment received: a transfer, not income");
    }
    if (otherSide) {
      return transfer(`Transfer from ${otherSide.name}`, source, otherSide, "Credit from one of your own accounts: a transfer, not income");
    }
    if (e.confidence === "low") return lowConfidence;
    if (!amount.ok) return { ...base, action: "review", reason: amount.reason };
    const payer = counterpartyName || merchantName || (merchantRaw ?? "");
    const merchant2 = payer || (kind === "salary_credit" ? "Salary" : "Incoming credit");
    const incomeList = ctx.incomeCategories && ctx.incomeCategories.length > 0 ? ctx.incomeCategories : [];
    const modelCategory2 = e.category ? incomeList.find((k) => k.toLowerCase() === e.category.trim().toLowerCase()) ?? null : null;
    const category2 = kind === "salary_credit" ? "Salary" : modelCategory2 ?? DEFAULT_INCOME_CATEGORY;
    return {
      ...base,
      action: "insert",
      category_source: kind === "salary_credit" ? "fixed" : modelCategory2 ? "model" : "uncategorized",
      reason: kind === "salary_credit" ? "Salary recorded as income" : "Incoming credit recorded as income",
      row: {
        merchant: merchant2.slice(0, 120),
        merchant_raw: merchantRaw,
        source_text: sourceFor(),
        amount: amount.magnitude,
        date,
        category: category2,
        notes: noteFor(amount.foreignNote),
        kind: "income",
        account_id: source?.id ?? null,
        counterparty_account_id: null
      }
    };
  }
  if ((kind === "transfer_out" || kind === "bill_payment") && otherSide) {
    return transfer(
      kind === "bill_payment" ? `Payment to ${otherSide.name}` : `Transfer to ${otherSide.name}`,
      source,
      otherSide,
      "Money moved between your own accounts: a transfer, not spending"
    );
  }
  let merchant = merchantName || counterpartyName;
  if (!merchant) {
    if (merchantRaw) {
      merchant = merchantRaw.slice(0, 120);
    } else {
      return {
        ...base,
        action: "review",
        reason: cleanMerchantText(e.merchant, 120) ? "merchant_not_in_email" : "Merchant could not be determined"
      };
    }
  }
  if (e.confidence === "low") return lowConfidence;
  if (!amount.ok) return { ...base, action: "review", reason: amount.reason };
  const signed = kind === "refund" ? -amount.magnitude : amount.magnitude;
  const fromRule = pickRule(ctx.rules, merchant, merchantRaw)?.category ?? null;
  const modelCategory = e.category_confidence === "high" && e.category ? ctx.knownCategories.find((k) => k.toLowerCase() === e.category.trim().toLowerCase()) ?? null : null;
  const category = fromRule ?? modelCategory ?? "Uncategorized";
  const category_source = fromRule ? "rule" : modelCategory ? "model" : "uncategorized";
  return {
    ...base,
    category_source,
    action: "insert",
    reason: kind === "refund" ? "Refund recorded as negative spend" : "Spending transaction",
    row: {
      merchant,
      merchant_raw: merchantRaw,
      source_text: sourceFor(),
      amount: signed,
      date,
      category,
      notes: noteFor(amount.foreignNote),
      kind: "expense",
      account_id: source?.id ?? null,
      counterparty_account_id: null
    }
  };
}
