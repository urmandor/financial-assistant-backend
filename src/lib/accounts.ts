import { isMissingRelationError } from "./kinds";

var ACCOUNT_TYPES = ["bank", "card", "wallet", "cash", "other"];
var MAX_ACCOUNT_NAME = 60;
var MAX_IDENTIFIERS = 20;
var MAX_IDENTIFIER_LEN = 30;
var MAX_ACCOUNT_NOTES = 300;
var TAIL_WORDS = String.raw`(?:ending(?:\s+in|\s+with)?|ends(?:\s+with)?|a\/c|acct|account|ac|card|wallet|mobile)`;
var TAIL_PREFIX = String.raw`(?:${TAIL_WORDS}\s*[:#-]?\s*(?:(?:no\.?|number|num)\s*[:#-]?\s*)?[*xX•]*\s*|[*xX•]+\s*-?\s*)`;
var TAIL_IDENTIFIER_RE = /^(?:ending|account|a\/c|acct|card|wallet|visa|master(?:card)?|xx+|[\s\d.\-/#*•])*$/i;
function tailRegex(tail) {
  return new RegExp(`(?<![0-9a-z])${TAIL_PREFIX}${tail}(?![0-9])`, "i");
}
export function normalizeForMatch(value) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function tokensOf(account) {
  const out = [];
  const seen = new Set();
  const push = (raw2, allowTail) => {
    const text5 = raw2.trim();
    if (!text5) return;
    const digits = text5.replace(/\D/g, "");
    if (allowTail && digits.length >= 3 && TAIL_IDENTIFIER_RE.test(text5)) {
      const tail = digits.slice(-4);
      const key2 = `t:${tail}`;
      if (!seen.has(key2)) {
        seen.add(key2);
        out.push({ kind: "tail", tail });
      }
      return;
    }
    const words = normalizeForMatch(text5);
    if (words.length < 3) return;
    const key = `n:${words}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: "name", words, compact: words.replace(/\s+/g, "") });
  };
  for (const id of account.identifiers) push(id, true);
  push(account.name, false);
  return out;
}
function matchesToken(token, text5, normalized, compact) {
  if (token.kind === "tail") return tailRegex(token.tail).test(text5);
  if (` ${normalized} `.includes(` ${token.words} `)) return true;
  return !token.words.includes(" ") && token.compact.length >= 6 && compact.includes(token.compact);
}
export function matchOwnAccounts(accounts, texts, opts = {}) {
  const found = [];
  const tokenCache = new Map();
  for (const raw2 of texts) {
    const text5 = typeof raw2 === "string" ? raw2 : "";
    if (!text5.trim()) continue;
    const normalized = normalizeForMatch(text5);
    const compact = normalized.replace(/\s+/g, "");
    for (const account of accounts) {
      if (found.includes(account)) continue;
      let tokens = tokenCache.get(account.id);
      if (!tokens) {
        tokens = tokensOf(account);
        tokenCache.set(account.id, tokens);
      }
      const hit = tokens.some((t) => {
        if (opts.only === "digits" && t.kind !== "tail") return false;
        if (opts.only === "names" && t.kind !== "name") return false;
        return matchesToken(t, text5, normalized, compact);
      });
      if (hit) found.push(account);
    }
  }
  return found;
}
export function matchOwnAccount(accounts, texts, opts = {}) {
  return matchOwnAccounts(accounts, texts, opts)[0] ?? null;
}
export function stripGreetingLines(text5) {
  return text5.split("\n").filter((line) => !/^\s*(dear|hello|hi|greetings|salam|assalam)/i.test(line)).join("\n");
}
export function findAccountByName(accounts, name) {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const exact = accounts.find((a) => a.name.trim().toLowerCase() === key);
  if (exact) return exact;
  const loose = normalizeForMatch(name);
  return accounts.find((a) => normalizeForMatch(a.name) === loose) ?? null;
}
function normalizeIdentifiers(input) {
  if (!Array.isArray(input)) return { ok: false, error: "identifiers must be a list of text values" };
  const out = [];
  for (const raw2 of input) {
    if (typeof raw2 !== "string") return { ok: false, error: "identifiers must be a list of text values" };
    const id = raw2.trim().toLowerCase();
    if (!id) continue;
    if (id.length > MAX_IDENTIFIER_LEN) return { ok: false, error: `each identifier must be ${MAX_IDENTIFIER_LEN} characters or fewer` };
    if (!out.includes(id)) out.push(id);
  }
  if (out.length > MAX_IDENTIFIERS) return { ok: false, error: `at most ${MAX_IDENTIFIERS} identifiers are allowed` };
  return { ok: true, value: out };
}
function checkName(input) {
  const name = typeof input === "string" ? input.trim() : "";
  if (name.length < 1 || name.length > MAX_ACCOUNT_NAME) return { ok: false, error: `name must be 1 to ${MAX_ACCOUNT_NAME} characters` };
  return { ok: true, value: name };
}
function checkType(input) {
  if (typeof input !== "string" || !ACCOUNT_TYPES.includes(input)) {
    return { ok: false, error: `type must be one of: ${ACCOUNT_TYPES.join(", ")}` };
  }
  return { ok: true, value: input };
}
export function checkNotes(input) {
  if (input === null || input === void 0) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: "notes must be text" };
  if (input.length > MAX_ACCOUNT_NOTES) return { ok: false, error: `notes must be ${MAX_ACCOUNT_NOTES} characters or fewer` };
  return { ok: true, value: input.trim() === "" ? null : input.trim() };
}
export function parseAccountCreate(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Request body must be a JSON object" };
  const o = body;
  const unknown = Object.keys(o).filter((k) => !["name", "type", "identifiers", "notes"].includes(k));
  if (unknown.length > 0) return { ok: false, error: `Unknown field(s): ${unknown.join(", ")}` };
  const name = checkName(o.name);
  if (!name.ok) return name;
  const type = o.type === void 0 ? { ok: true, value: "bank" } : checkType(o.type);
  if (!type.ok) return type;
  const ids = o.identifiers === void 0 ? { ok: true, value: [] } : normalizeIdentifiers(o.identifiers);
  if (!ids.ok) return ids;
  const notes = checkNotes(o.notes);
  if (!notes.ok) return notes;
  return { ok: true, value: { name: name.value, type: type.value, identifiers: ids.value, notes: notes.value } };
}
export function parseAccountPatch(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Request body must be a JSON object" };
  const o = body;
  const unknown = Object.keys(o).filter((k) => !["name", "type", "identifiers", "notes"].includes(k));
  if (unknown.length > 0) return { ok: false, error: `Unknown field(s): ${unknown.join(", ")}` };
  const patch = {};
  if (o.name !== void 0) {
    const r = checkName(o.name);
    if (!r.ok) return r;
    patch.name = r.value;
  }
  if (o.type !== void 0) {
    const r = checkType(o.type);
    if (!r.ok) return r;
    patch.type = r.value;
  }
  if (o.identifiers !== void 0) {
    const r = normalizeIdentifiers(o.identifiers);
    if (!r.ok) return r;
    patch.identifiers = r.value;
  }
  if (o.notes !== void 0) {
    const r = checkNotes(o.notes);
    if (!r.ok) return r;
    patch.notes = r.value;
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "Provide at least one of: name, type, identifiers, notes" };
  return { ok: true, value: patch };
}
var UNIQUE_VIOLATION = "23505";
var warnedMissing = false;
export async function loadAccountsSafe(db) {
  try {
    const { data, error } = await db.from("accounts").select("*").order("name");
    if (error) {
      if (!warnedMissing) {
        warnedMissing = true;
        console.warn(
          isMissingRelationError(error) ? "Accounts table is missing (run database/alter-transaction-kinds.sql); continuing with no accounts" : "Accounts could not be read; continuing with no accounts"
        );
      }
      return [];
    }
    return (data ?? []).map(cleanAccount);
  } catch {
    if (!warnedMissing) {
      warnedMissing = true;
      console.warn("Accounts could not be read; continuing with no accounts");
    }
    return [];
  }
}
function cleanAccount(row) {
  return { ...row, identifiers: Array.isArray(row.identifiers) ? row.identifiers : [] };
}
export async function listAccounts(db) {
  const { data, error } = await db.from("accounts").select("*").order("name");
  if (error) return { data: null, error: new Error(error.message) };
  return { data: (data ?? []).map(cleanAccount), error: null };
}
export async function createAccount(db, input) {
  const { data: all, error: listError } = await listAccounts(db);
  if (listError || !all) return { ok: false, status: 500, error: "Failed to save the account (has database/alter-transaction-kinds.sql been run?)" };
  if (all.some((a) => a.name.trim().toLowerCase() === input.name.toLowerCase())) {
    return { ok: false, status: 409, error: "An account with that name already exists" };
  }
  const { data, error } = await db.from("accounts").insert(input).select().single();
  if (error || !data) {
    if (error?.code === UNIQUE_VIOLATION) return { ok: false, status: 409, error: "An account with that name already exists" };
    console.error("Account create error:", error?.code ?? error?.message);
    return { ok: false, status: 500, error: "Failed to save the account" };
  }
  return { ok: true, account: cleanAccount(data), created: true };
}
export async function updateAccount(db, id, patch) {
  if (patch.name !== void 0) {
    const { data: all, error: listError } = await listAccounts(db);
    if (listError || !all) return { ok: false, status: 500, error: "Failed to update the account" };
    if (all.some((a) => a.id !== id && a.name.trim().toLowerCase() === patch.name.toLowerCase())) {
      return { ok: false, status: 409, error: "An account with that name already exists" };
    }
  }
  const { data, error } = await db.from("accounts").update(patch).eq("id", id).select().maybeSingle();
  if (error) {
    if (error.code === UNIQUE_VIOLATION) return { ok: false, status: 409, error: "An account with that name already exists" };
    console.error("Account update error:", error.code ?? error.message);
    return { ok: false, status: 500, error: "Failed to update the account" };
  }
  if (!data) return { ok: false, status: 404, error: "Account not found" };
  return { ok: true, account: cleanAccount(data) };
}
export async function deleteAccount(db, id) {
  const { data, error } = await db.from("accounts").delete().eq("id", id).select().maybeSingle();
  if (error) {
    console.error("Account delete error:", error.code ?? error.message);
    return { ok: false, status: 500, error: "Failed to delete the account" };
  }
  if (!data) return { ok: false, status: 404, error: "Account not found" };
  return { ok: true, account: cleanAccount(data) };
}
export async function upsertAccountByName(db, args, userId) {
  const name = checkName(args.name);
  if (!name.ok) return { ok: false, status: 500, error: name.error };
  const { data: all, error } = await listAccounts(db);
  if (error || !all) return { ok: false, status: 500, error: "Could not read accounts" };
  const existing = findAccountByName(all, name.value);
  const ids = args.identifiers === void 0 || args.identifiers === null ? null : normalizeIdentifiers(args.identifiers);
  if (ids && !ids.ok) return { ok: false, status: 500, error: ids.error };
  const type = args.type === void 0 || args.type === null ? null : checkType(args.type);
  if (type && !type.ok) return { ok: false, status: 500, error: type.error };
  const notes = args.notes === void 0 || args.notes === null ? null : checkNotes(args.notes);
  if (notes && !notes.ok) return { ok: false, status: 500, error: notes.error };
  if (existing) {
    const patch = {};
    if (ids?.ok) patch.identifiers = ids.value;
    if (type?.ok) patch.type = type.value;
    if (notes?.ok) patch.notes = notes.value;
    if (Object.keys(patch).length === 0) return { ok: true, account: existing, created: false };
    const res = await updateAccount(db, existing.id, patch);
    return res.ok ? { ...res, created: false } : res;
  }
  return createAccount(db, {
    name: name.value,
    type: type?.ok ? type.value : "bank",
    identifiers: ids?.ok ? ids.value : [],
    notes: notes?.ok ? notes.value : null,
    ...userId ? { user_id: userId } : {}
  });
}
export async function removeAccountByName(db, nameIn) {
  const name = typeof nameIn === "string" ? nameIn.trim() : "";
  if (!name) return { ok: false, error: "I couldn't tell which account to remove. Please give its name." };
  const { data: all, error } = await listAccounts(db);
  if (error || !all) return { ok: false, error: "Sorry, I couldn't read your accounts." };
  const found = findAccountByName(all, name);
  if (!found) return { ok: false, error: `I couldn't find an account called "${name}", so nothing was removed.` };
  const res = await deleteAccount(db, found.id);
  return res.ok ? { ok: true, account: res.account } : { ok: false, error: "Sorry, I couldn't remove that account." };
}
