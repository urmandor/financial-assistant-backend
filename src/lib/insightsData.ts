import { effectiveBudgets, fetchBudgetRows, fetchTransactionsBetween } from "./actuals";
import { listGoals } from "./goals";
import { DIGEST_PERIOD_DAYS, NEGATIVE_BALANCE_HORIZON_MONTHS } from "./insightsConfig";
import { addDays, addMonths, karachiMonthStart, karachiToday } from "./months";
import { runProjection } from "./projection";

export async function loadInsightsData(supabase, now = new Date()) {
  const today = karachiToday(now);
  const month = karachiMonthStart(now);
  const recentFrom = addDays(today, -2 * DIGEST_PERIOD_DAYS);
  const [legacyBudgets, monthTransactions, recentTransactions, lastTx, goalsRes, projection, oneOffs] = await Promise.all([
    fetchBudgetRows(supabase),
    fetchTransactionsBetween(supabase, month, addMonths(month, 1)),
    fetchTransactionsBetween(supabase, recentFrom, addDays(today, 1)),
    supabase.from("transactions").select("date").order("date", { ascending: false }).limit(1),
    listGoals(supabase, now),
    runProjection(supabase, { months: NEGATIVE_BALANCE_HORIZON_MONTHS, startMonth: month }),
    supabase.from("assumptions").select("key, label, start_month").eq("is_recurring", false)
  ]);
  const budgets2 = await effectiveBudgets(supabase, month, now, { legacy: legacyBudgets, projections: projection.projections });
  if (lastTx.error) throw new Error(`Failed to fetch last transaction: ${lastTx.error.message}`);
  if (goalsRes.error) throw new Error(`Failed to fetch goals: ${goalsRes.error.message}`);
  if (oneOffs.error) throw new Error(`Failed to fetch assumptions: ${oneOffs.error.message}`);
  return {
    now,
    today,
    month,
    budgets: budgets2,
    monthTransactions,
    recentTransactions,
    lastTransactionDate: lastTx.data?.[0]?.date ?? null,
    goals: goalsRes.data ?? [],
    projections: projection.projections,
    oneOffAssumptions: oneOffs.data ?? []
  };
}
