import { deleteBudgetEntry } from "./budgets";
import { deleteCategory, renameCategory } from "./categories";

var text4 = (v) => typeof v === "string" ? v.trim() : "";
export async function renameCategoryFromChat(supabase, args) {
  const name = text4(args.name);
  const newName = text4(args.new_name);
  if (!name || !newName) return { ok: false, reply: "I couldn't tell which category to rename or what to call it \u2014 please give the current and the new name." };
  if (args.merge !== void 0 && args.merge !== null && typeof args.merge !== "boolean") {
    return { ok: false, reply: "I couldn't tell whether to merge the categories \u2014 nothing was changed." };
  }
  const result = await renameCategory(supabase, name, { name: newName, merge: args.merge === true });
  if (result.ok) return { ok: true, output: result.output };
  if (result.status === 409) {
    return {
      ok: false,
      reply: `${result.error} I haven't changed anything. Do you want me to merge '${name}' into it? Its transactions and rules would move there, and '${name}' would disappear.`
    };
  }
  if (result.status === 500) return { ok: false, reply: `Sorry, I couldn't rename that category. ${result.error}` };
  return { ok: false, reply: `I couldn't rename that category: ${result.error}.` };
}
export async function deleteCategoryFromChat(supabase, args) {
  const name = text4(args.name);
  if (!name) return { ok: false, reply: "I couldn't tell which category to delete \u2014 please give its name." };
  if (args.reassign_to !== void 0 && args.reassign_to !== null && typeof args.reassign_to !== "string") {
    return { ok: false, reply: "I couldn't tell where to move its transactions \u2014 nothing was deleted." };
  }
  const result = await deleteCategory(supabase, name, text4(args.reassign_to) || null);
  if (result.ok) return { ok: true, output: result.output };
  if (result.status === 404) return { ok: false, reply: `I couldn't find a category called "${name}", so nothing was deleted.` };
  if (result.status === 500) return { ok: false, reply: `Sorry, I couldn't delete that category. ${result.error}` };
  return { ok: false, reply: `I couldn't delete that category: ${result.error}.` };
}
export async function deleteBudgetFromChat(supabase, args) {
  const category = text4(args.category);
  if (!category) return { ok: false, reply: "I couldn't tell which budget to delete \u2014 please give the category." };
  const result = await deleteBudgetEntry(supabase, category);
  if (result.ok) {
    return {
      ok: true,
      output: {
        success: true,
        category: result.value.category,
        monthly_limit: Number(result.value.monthly_limit),
        note: "Only the monthly limit was removed; transactions and rules for this category are unchanged."
      }
    };
  }
  if (result.status === 404) return { ok: false, reply: `There's no budget for "${category}", so nothing was deleted.` };
  return { ok: false, reply: `Sorry, I couldn't delete that budget. ${result.error}` };
}
