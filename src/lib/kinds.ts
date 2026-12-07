export const TX_KINDS = ["expense", "income", "transfer"];
export const INCOME_CATEGORIES = [
  "Salary",
  "Gift",
  "Reimbursement",
  "Loan repayment",
  "Sale",
  "Business",
  "Interest",
  "Other income"
];
export const TRANSFER_CATEGORY = "Transfer";
export const DEFAULT_INCOME_CATEGORY = "Other income";
export const DEFAULT_EXPENSE_CATEGORY = "Uncategorized";
export function isTxKind(value) {
  return typeof value === "string" && TX_KINDS.includes(value);
}
export function kindOf(row) {
  return isTxKind(row?.kind) ? row.kind : "expense";
}
function isExpense(row) {
  return kindOf(row) === "expense";
}
export function personOf(row) {
  const p = row?.person;
  return typeof p === "string" && p.trim() !== "" ? p.trim() : null;
}
function isOwn(row) {
  return personOf(row) === null;
}
export function isOwnExpense(row) {
  return isExpense(row) && isOwn(row);
}
export function isOwnIncome(row) {
  return kindOf(row) === "income" && isOwn(row);
}
export function defaultCategoryFor(kind) {
  return kind === "income" ? DEFAULT_INCOME_CATEGORY : kind === "transfer" ? TRANSFER_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
}
var norm = (value) => value.trim().toLowerCase();
function isTransferCategory(name) {
  return norm(name) === norm(TRANSFER_CATEGORY);
}
export function incomeCategoryNames(sets) {
  const expense = new Set(sets.expense.map(norm));
  const out = [];
  const seen = new Set();
  for (const name of [...sets.income, ...INCOME_CATEGORIES]) {
    const key = norm(name);
    if (!key || seen.has(key) || expense.has(key) && !sets.income.some((n) => norm(n) === key)) continue;
    seen.add(key);
    out.push(name.trim());
  }
  return out;
}
export function checkCategoryForKind(kind, category, sets) {
  const name = category.trim();
  if (kind === "transfer") {
    if (!isTransferCategory(name)) return { ok: false, error: `A transfer's category is always ${TRANSFER_CATEGORY}` };
    return { ok: true, value: TRANSFER_CATEGORY };
  }
  if (kind === "income") {
    const found = incomeCategoryNames(sets).find((n) => norm(n) === norm(name));
    if (!found) {
      return {
        ok: false,
        error: `'${name}' is not an income category. Use one of: ${incomeCategoryNames(sets).join(", ")} (or create an income category first)`
      };
    }
    return { ok: true, value: found };
  }
  if (isTransferCategory(name)) return { ok: false, error: `'${TRANSFER_CATEGORY}' is reserved for transfers` };
  const expenseNamed = sets.expense.some((n) => norm(n) === norm(name));
  if (!expenseNamed && incomeCategoryNames(sets).some((n) => norm(n) === norm(name))) {
    return { ok: false, error: `'${name}' is an income category and cannot be used for an expense` };
  }
  return { ok: true, value: name };
}
export function ruleCategoryError(category) {
  const key = norm(category);
  if (key === norm(TRANSFER_CATEGORY)) return `'${TRANSFER_CATEGORY}' is reserved for transfers; rules only categorize expenses`;
  if (INCOME_CATEGORIES.some((n) => norm(n) === key)) return `'${category.trim()}' is an income category; rules only categorize expenses`;
  return null;
}
export function budgetCategoryError(category) {
  const key = norm(category);
  if (key === norm(TRANSFER_CATEGORY) || INCOME_CATEGORIES.some((n) => norm(n) === key)) {
    return `'${category.trim()}' is not an expense category; budgets are for expense categories only`;
  }
  return null;
}
export function isMissingColumnError(error) {
  if (!error) return false;
  return error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|could not find the .* column/i.test(error.message ?? "");
}
export function isMissingRelationError(error) {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /relation .* does not exist|could not find the table/i.test(error.message ?? "");
}
export function kindColumns(f) {
  const out = {};
  if (f.kind && f.kind !== "expense") out.kind = f.kind;
  if (f.account_id) out.account_id = f.account_id;
  if (f.counterparty_account_id) out.counterparty_account_id = f.counterparty_account_id;
  return out;
}
var round2 = (n) => Math.round(n * 100) / 100;
export function summarizeByKind(rows2) {
  let total = 0;
  let income = 0;
  let transfer = 0;
  const byCategory = {};
  const byPerson = {};
  for (const t of rows2) {
    const amount = Number(t.amount);
    const kind = kindOf(t);
    const person = personOf(t);
    if (person && kind !== "transfer") {
      const entry = byPerson[person] ??= { spent_for: 0, repaid: 0 };
      if (kind === "income") entry.repaid = round2(entry.repaid + amount);
      else entry.spent_for = round2(entry.spent_for + amount);
      continue;
    }
    if (kind === "income") income += amount;
    else if (kind === "transfer") transfer += amount;
    else {
      total += amount;
      byCategory[t.category] = round2((byCategory[t.category] ?? 0) + amount);
    }
  }
  return { total_amount: round2(total), by_category: byCategory, income_total: round2(income), transfer_total: round2(transfer), by_person: byPerson };
}
