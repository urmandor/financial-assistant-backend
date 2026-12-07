import { loadCategoryKindSets } from "./categories";
import { checkCategoryForKind, defaultCategoryFor, kindOf } from "./kinds";
import { matchCategoryForMerchant } from "./rules";
import { checkAmountForKind } from "./transactionInput";

export async function resolveCategoryForNew(db, kind, category, merchant) {
  if (category) {
    const checked = checkCategoryForKind(kind, category, await loadCategoryKindSets(db));
    return checked.ok ? { ok: true, value: checked.value } : { ok: false, error: checked.error };
  }
  if (kind === "expense") return { ok: true, value: await matchCategoryForMerchant(db, merchant) };
  return { ok: true, value: defaultCategoryFor(kind) };
}
export async function resolveUpdateChanges(db, before, changes) {
  const oldKind = kindOf(before);
  const newKind = changes.kind ?? oldKind;
  const kindChanged = newKind !== oldKind;
  const out = { ...changes };
  const amount = changes.amount ?? Number(before.amount);
  const signed = checkAmountForKind(newKind, amount);
  if (!signed.ok) return { ok: false, error: signed.error };
  if (changes.category !== void 0) {
    const checked = checkCategoryForKind(newKind, changes.category, await loadCategoryKindSets(db));
    if (!checked.ok) return { ok: false, error: checked.error };
    out.category = checked.value;
  } else if (kindChanged) {
    out.category = defaultCategoryFor(newKind);
  }
  if (newKind !== "transfer") {
    if (changes.counterparty_account_id) return { ok: false, error: "counterparty_account_id only applies to transfers" };
    if (kindChanged || changes.counterparty_account_id === null) out.counterparty_account_id = null;
  }
  const accountId = out.account_id !== void 0 ? out.account_id : before.account_id ?? null;
  const counterpartyId = out.counterparty_account_id !== void 0 ? out.counterparty_account_id : before.counterparty_account_id ?? null;
  if (accountId && accountId === counterpartyId) return { ok: false, error: "A transfer needs two different accounts" };
  return { ok: true, value: out };
}
