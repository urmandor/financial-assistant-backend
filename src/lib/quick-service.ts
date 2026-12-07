import { extractQuickExpense, getGenAI } from "./gemini";
import { karachiToday } from "./months";
import { decideQuickExpense, sanitizeQuickText } from "./quick-expense";
import { getSupabase } from "./supabase";
import { loadExtractionContext } from "../routes/email-webhook";

export const defaultQuickDeps = {
  extract: (env2, text5, todayIso, ctx) => extractQuickExpense(getGenAI(env2.GEMINI_API_KEY), text5, todayIso, ctx),
  getDb: getSupabase,
  now: () => new Date()
};
export class QuickExtractionError extends Error {
  };
export async function decideFromText(env2, db, deps, rawText) {
  const sourceText = sanitizeQuickText(rawText);
  const now = deps.now();
  const context = await loadExtractionContext(db);
  let extracted;
  try {
    extracted = await deps.extract(env2, sourceText, karachiToday(now), {
      categories: context.categories,
      examples: context.examples,
      accounts: context.accounts,
      incomeCategories: context.incomeCategories
    });
  } catch (err) {
    throw new QuickExtractionError(describeError2(err));
  }
  const decision = decideQuickExpense(extracted, {
    rules: context.rules,
    knownCategories: context.categories,
    now,
    accounts: context.accounts,
    incomeCategories: context.incomeCategories,
    sourceText
  });
  return { decision, extracted, sourceText };
}
export function describeError2(err) {
  if (err instanceof Error) {
    const status = err.status;
    return `${err.name}${status !== void 0 ? ` (${String(status)})` : ""}`;
  }
  return "unknown error";
}
