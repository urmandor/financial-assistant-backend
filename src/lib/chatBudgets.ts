import { UNLINKED_PLAN_CATEGORY } from "./actuals";
import { upsertAssumption } from "./assumptions";
import { budgetCategoryError } from "./kinds";
import { MAX_PLAN_CATEGORY_LEN, generateKey, parseAmount } from "./planItems";

var text3 = (v) => typeof v === "string" ? v.trim() : "";
var norm5 = (v) => v.trim().toLowerCase();
export async function setCategoryBudgetFromChat(supabase, args, userId) {
  const category = text3(args.category);
  if (!category || norm5(category) === UNLINKED_PLAN_CATEGORY || category.length > MAX_PLAN_CATEGORY_LEN) {
    return { ok: false, reply: "I couldn't tell which spending category the budget is for \u2014 please give a category name." };
  }
  const kindError = budgetCategoryError(category);
  if (kindError) return { ok: false, reply: `I couldn't set that budget: ${kindError}.` };
  const hasAmount = args.monthly_amount !== void 0 && args.monthly_amount !== null && args.monthly_amount !== "";
  const amount = hasAmount ? parseAmount(args.monthly_amount) : null;
  if (hasAmount && (amount === null || amount <= 0)) return { ok: false, reply: "The monthly budget has to be a PKR amount greater than 0." };
  const { data, error } = await supabase.from("assumptions").select("*");
  if (error) return { ok: false, reply: `Sorry, I couldn't read the plan. ${error.message}` };
  const rows2 = data ?? [];
  const covers = (r) => norm5(r.category ?? "") === norm5(category) || (r.spend_categories ?? []).some((c) => norm5(c) === norm5(category));
  const linked = rows2.filter((r) => r.assumption_type === "cost" && covers(r));
  const itemKey = text3(args.plan_item_key);
  if (itemKey) {
    const row = rows2.find((r) => r.key === itemKey);
    if (!row) return { ok: false, reply: `I couldn't find a plan item with the key "${itemKey}".` };
    if (row.assumption_type !== "cost") return { ok: false, reply: `"${row.label}" is not a cost item, so it can't carry a budget.` };
    const existingCovered = (row.spend_categories ?? []).length > 0 ? row.spend_categories : row.category && norm5(row.category) !== UNLINKED_PLAN_CATEGORY ? [row.category] : [];
    const covered = existingCovered.some((c) => norm5(c) === norm5(category)) ? existingCovered : [...existingCovered, category];
    const saved = await upsertAssumption(supabase, {
      key: itemKey,
      spend_categories: covered,
      ...amount !== null ? { value: amount } : {}
    });
    if (saved.error) return { ok: false, reply: `Sorry, I couldn't update that plan item. ${saved.error.message}` };
    return {
      ok: true,
      output: {
        success: true,
        category,
        plan_item_key: itemKey,
        action: "linked_existing_item",
        monthly_amount: amount,
        note: "The category budget is the sum of its linked plan cost items for each month."
      }
    };
  }
  if (linked.length > 0) {
    const list = linked.map((r) => `[${r.key}] ${r.label}`).join(", ");
    return {
      ok: false,
      reply: `"${category}" already gets its budget from plan items (${list}). Tell me which one to change (set its value), or ask me to add another item.`
    };
  }
  if (amount === null) return { ok: false, reply: `What monthly amount in PKR should the ${category} budget be?` };
  const key = generateKey(`${category} budget`, new Set(rows2.map((r) => r.key)));
  const created = await upsertAssumption(supabase, {
    key,
    label: `${category} budget`,
    value: amount,
    category,
    assumption_type: "cost",
    is_recurring: true,
    ...userId ? { user_id: userId } : {}
  });
  if (created.error) return { ok: false, reply: `Sorry, I couldn't add that to the plan. ${created.error.message}` };
  return {
    ok: true,
    output: {
      success: true,
      category,
      plan_item_key: key,
      action: "created_plan_item",
      monthly_amount: amount,
      note: "Added as a recurring plan cost, so it also counts in the cash-flow projection."
    }
  };
}
