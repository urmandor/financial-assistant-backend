import { checkNotes } from "./accounts";
import { TX_KINDS, isTxKind } from "./kinds";

var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function checkKind(input) {
  if (!isTxKind(input)) return { ok: false, error: `kind must be one of: ${TX_KINDS.join(", ")}` };
  return { ok: true, value: input };
}
export function checkAccountId(input, field) {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "string" || !UUID_PATTERN.test(input)) return { ok: false, error: `${field} must be an account id or null` };
  return { ok: true, value: input.toLowerCase() };
}
export function checkAmountForKind(kind, amount) {
  if (kind !== "expense" && amount <= 0) return { ok: false, error: `${kind} amounts must be positive` };
  return { ok: true, value: amount };
}
var MAX_SEARCH_CHARS = 100;
export function checkSearch(input) {
  const q = (input ?? "").trim();
  if (q.length > MAX_SEARCH_CHARS) return { ok: false, error: `q must be at most ${MAX_SEARCH_CHARS} characters` };
  return { ok: true, value: q === "" ? null : q };
}
export function searchOrFilter(q) {
  const like = q.replace(/[\\%_]/g, (ch) => `\\${ch}`).replace(/\*/g, "_");
  const quoted = `*${like}*`.replace(/[\\"]/g, (ch) => `\\${ch}`);
  return ["merchant", "merchant_raw", "notes"].map((col) => `${col}.ilike."${quoted}"`).join(",");
}
var ISO_DATE_RE3 = /^\d{4}-\d{2}-\d{2}$/;
function isRealDate(value) {
  if (!ISO_DATE_RE3.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function checkMerchant(input) {
  const merchant = typeof input === "string" ? input.trim() : "";
  if (merchant.length < 1 || merchant.length > 120) return { ok: false, error: "merchant must be 1 to 120 characters" };
  return { ok: true, value: merchant };
}
export function checkAmount(input) {
  if (typeof input !== "number" || !Number.isFinite(input) || Math.abs(input) >= 1e9) {
    return { ok: false, error: "amount must be a finite number with absolute value below 1,000,000,000" };
  }
  return { ok: true, value: input };
}
export function checkCategory(input) {
  const category = typeof input === "string" ? input.trim() : "";
  if (category.length < 1 || category.length > 60) return { ok: false, error: "category must be 1 to 60 characters" };
  return { ok: true, value: category };
}
export function checkDate(input) {
  if (typeof input !== "string" || !isRealDate(input)) {
    return { ok: false, error: "date must be a real calendar date in YYYY-MM-DD format" };
  }
  return { ok: true, value: input };
}
export function checkNotes2(input) {
  if (input !== null && typeof input !== "string") return { ok: false, error: "notes must be a string or null" };
  if (typeof input === "string" && input.length > 500) return { ok: false, error: "notes must be at most 500 characters" };
  return { ok: true, value: typeof input === "string" && input.trim() ? input : null };
}
var NEW_FIELDS = ["amount", "merchant", "category", "date", "notes", "kind", "account_id", "counterparty_account_id", "person"];
export function parseNewTransaction(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const input = body;
  const unknown = Object.keys(input).filter((k) => !NEW_FIELDS.includes(k));
  if (unknown.length > 0) return { ok: false, error: `Unknown field(s): ${unknown.join(", ")}` };
  if (input.merchant === void 0) return { ok: false, error: "merchant is required" };
  if (input.amount === void 0) return { ok: false, error: "amount is required" };
  const merchant = checkMerchant(input.merchant);
  if (!merchant.ok) return merchant;
  const amount = checkAmount(input.amount);
  if (!amount.ok) return amount;
  if (amount.value === 0) return { ok: false, error: "amount must not be zero" };
  let category = null;
  if (input.category !== void 0) {
    const c = checkCategory(input.category);
    if (!c.ok) return c;
    category = c.value;
  }
  let date = null;
  if (input.date !== void 0) {
    const d = checkDate(input.date);
    if (!d.ok) return d;
    date = d.value;
  }
  let notes = null;
  if (input.notes !== void 0) {
    const n = checkNotes2(input.notes);
    if (!n.ok) return n;
    notes = n.value;
  }
  let kind = "expense";
  if (input.kind !== void 0) {
    const k = checkKind(input.kind);
    if (!k.ok) return k;
    kind = k.value;
  }
  const signed = checkAmountForKind(kind, amount.value);
  if (!signed.ok) return signed;
  let accountId = null;
  if (input.account_id !== void 0) {
    const a = checkAccountId(input.account_id, "account_id");
    if (!a.ok) return a;
    accountId = a.value;
  }
  let counterpartyId = null;
  if (input.counterparty_account_id !== void 0) {
    const a = checkAccountId(input.counterparty_account_id, "counterparty_account_id");
    if (!a.ok) return a;
    counterpartyId = a.value;
  }
  if (accountId && accountId === counterpartyId) return { ok: false, error: "A transfer needs two different accounts" };
  if (kind !== "transfer" && counterpartyId) return { ok: false, error: "counterparty_account_id only applies to transfers" };
  let person;
  if (input.person !== void 0) {
    if (input.person !== null && typeof input.person !== "string") return { ok: false, error: 'person must be a name, "me" or null' };
    person = input.person;
  }
  return {
    ok: true,
    value: {
      person,
      amount: amount.value,
      merchant: merchant.value,
      category,
      date,
      notes,
      kind,
      account_id: accountId,
      counterparty_account_id: counterpartyId
    }
  };
}
