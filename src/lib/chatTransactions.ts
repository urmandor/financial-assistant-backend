import { findAccountByName, loadAccountsSafe, removeAccountByName, upsertAccountByName } from "./accounts";
import { TX_KINDS, isTxKind, kindColumns } from "./kinds";
import { karachiToday } from "./months";
import { personColumnError, resolveNewPerson } from "./people";
import { resolveCategoryForNew } from "./transactionKinds";

var ISO_DATE_RE4 = /^\d{4}-\d{2}-\d{2}$/;
function text2(value) {
  return typeof value === "string" ? value.trim() : value === void 0 || value === null ? "" : String(value).trim();
}
function accountNames(accounts) {
  return accounts.length > 0 ? accounts.map((a) => a.name).join(", ") : "none yet";
}
function transferLabel(from, to) {
  if (from && to) return `Transfer from ${from.name} to ${to.name}`;
  return to ? `Transfer to ${to.name}` : `Transfer from ${from?.name ?? "account"}`;
}
export async function logTransactionFromChat(db, args, now = new Date(), userId) {
  const kindArg = text2(args.kind);
  if (kindArg && !isTxKind(kindArg)) {
    return { ok: false, reply: `A transaction's kind has to be one of: ${TX_KINDS.join(", ")}.` };
  }
  const kind = kindArg ? kindArg : "expense";
  const amount = args.amount === void 0 || args.amount === null ? NaN : Number(args.amount);
  if (Number.isNaN(amount)) {
    return { ok: false, reply: `I couldn't understand that ${kind === "expense" ? "expense" : kind} \u2014 please specify the amount${kind === "expense" ? " and what it was for" : ""}.` };
  }
  if (kind !== "expense" && amount <= 0) {
    return { ok: false, reply: `A${kind === "income" ? "n income" : " transfer"} amount has to be more than zero.` };
  }
  const spokenMerchant = text2(args.merchant);
  const counterparty = text2(args.counterparty);
  const requestedCategory = text2(args.category);
  let merchant = spokenMerchant;
  let accountId = null;
  let counterpartyId = null;
  if (kind === "expense") {
    if (!merchant) return { ok: false, reply: "I couldn't understand that expense \u2014 please specify what it was for and the amount." };
  } else if (kind === "income") {
    merchant = counterparty || spokenMerchant || (requestedCategory.toLowerCase() === "salary" ? "Salary" : "Income");
  } else {
    const accounts = await loadAccountsSafe(db);
    const fromName = text2(args.from_account);
    const toName = text2(args.to_account);
    const from = fromName ? findAccountByName(accounts, fromName) : null;
    const to = toName ? findAccountByName(accounts, toName) : null;
    if (fromName && !from) {
      return { ok: false, reply: `I don't have an account called "${fromName}". Your accounts: ${accountNames(accounts)}. Which one do you mean, or shall I add "${fromName}" as a new account? Nothing was logged.` };
    }
    if (toName && !to) {
      return { ok: false, reply: `I don't have an account called "${toName}". Your accounts: ${accountNames(accounts)}. Which one do you mean, or shall I add "${toName}" as a new account? Nothing was logged.` };
    }
    if (!from && !to) {
      return { ok: false, reply: `Which of your accounts did the money move from or to? Your accounts: ${accountNames(accounts)}. I can also add a new one. Nothing was logged.` };
    }
    if (from && to && from.id === to.id) return { ok: false, reply: "A transfer needs two different accounts. Nothing was logged." };
    accountId = from?.id ?? null;
    counterpartyId = to?.id ?? null;
    merchant = spokenMerchant || transferLabel(from, to);
  }
  const category = await resolveCategoryForNew(db, kind, requestedCategory || null, merchant);
  if (!category.ok) return { ok: false, reply: `I couldn't log that: ${category.error}.` };
  const date = text2(args.date) && ISO_DATE_RE4.test(text2(args.date)) ? text2(args.date) : karachiToday(now);
  const notes = args.notes ? String(args.notes) : null;
  const who = await resolveNewPerson(db, { explicit: args.person === void 0 ? void 0 : text2(args.person) || "me", merchant, accountId, texts: [notes], kind });
  if (!who.ok) return { ok: false, reply: `I couldn't log that: ${who.error}.` };
  const { data: transaction, error } = await db.from("transactions").insert({
    ...userId ? { user_id: userId } : {},
    ...who.value && kind !== "transfer" ? { person: who.value } : {},
    merchant,
    amount,
    category: category.value,
    date,
    notes,
    ...kindColumns({ kind, account_id: accountId, counterparty_account_id: counterpartyId })
  }).select().single();
  if (error) {
    console.error("Transaction insert error:", error);
    if (who.value && personColumnError(error)) return { ok: false, reply: personColumnError(error) };
    return { ok: false, reply: `Sorry, I couldn't log that ${kind === "expense" ? "expense" : kind}. ${error.message}` };
  }
  return { ok: true, output: { success: true, transaction } };
}
export async function setAccountFromChat(db, args, userId) {
  const res = await upsertAccountByName(db, args, userId);
  if (!res.ok) return { ok: false, reply: `I couldn't save that account: ${res.error}` };
  const a = res.account;
  return {
    ok: true,
    output: { success: true, created: res.created === true, account: { name: a.name, type: String(a.type), identifiers: a.identifiers, notes: a.notes ?? null } }
  };
}
export async function removeAccountFromChat(db, args, userId) {
  const res = await removeAccountByName(db, args.name, userId);
  if (!res.ok) return { ok: false, reply: res.error };
  return {
    ok: true,
    output: { success: true, removed: res.account.name, note: "Transactions that used this account were kept; they just no longer link to it." }
  };
}
