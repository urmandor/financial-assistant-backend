import { personColumnError, resolvePersonName } from "./people";
import { applyOnlyRule, deleteRuleByPattern, upsertRuleByPattern, validateRuleInput } from "./rulesAdmin";

function parseApplyMode(value) {
  if (value === void 0 || value === null || value === "") return "none";
  const v = String(value).trim().toLowerCase();
  return v === "none" || v === "uncategorized" || v === "all" ? v : null;
}
export async function setCategoryRule(supabase, args, userId) {
  const checked = validateRuleInput(args.merchant_pattern, args.category);
  if (!checked.ok) {
    return { ok: false, reply: `I couldn't save that rule: ${checked.error}.` };
  }
  const mode = parseApplyMode(args.apply_to_existing);
  if (mode === null) {
    return { ok: false, reply: "I couldn't tell whether to change existing transactions \u2014 nothing was saved." };
  }
  const { merchant_pattern: pattern, category } = checked.rule;
  let person;
  if (args.person !== void 0 && args.person !== null && String(args.person).trim() !== "") {
    const who = await resolvePersonName(supabase, String(args.person).trim());
    if (!who.ok) return { ok: false, reply: `I couldn't save that rule: ${who.error}.` };
    person = who.value;
  }
  const { rule, created, error } = await upsertRuleByPattern(supabase, pattern, category, userId);
  if (error || !rule) {
    console.error("Chat rule upsert error:", error);
    return { ok: false, reply: "Sorry, I couldn't save that rule." };
  }
  if (person !== void 0) {
    const { error: personError } = await supabase.from("rules").update({ person }).eq("id", rule.id);
    if (personError) return { ok: false, reply: personColumnError(personError) ?? "Sorry, I couldn't save who that rule is for." };
  }
  const output = {
    success: true,
    created,
    rule: { id: rule.id, merchant_pattern: rule.merchant_pattern, category: rule.category },
    applied: null
  };
  output.person = person === void 0 ? void 0 : person ?? "me";
  if (mode === "none") return { ok: true, output };
  const scope = mode;
  const { plan, error: applyError } = await applyOnlyRule(supabase, { merchant_pattern: pattern, category, ...person !== void 0 ? { person } : {} }, scope, false);
  if (applyError || !plan) {
    console.error("Chat rule apply error:", applyError);
    output.apply_error = "The rule was saved, but updating existing transactions failed.";
    return { ok: true, output };
  }
  output.applied = { scope, changed: plan.changed, matched: plan.matched, samples: plan.samples };
  return { ok: true, output };
}
export async function deleteCategoryRule(supabase, args) {
  const pattern = typeof args.merchant_pattern === "string" ? args.merchant_pattern.trim().toLowerCase() : "";
  if (!pattern) return { ok: false, reply: "I couldn't tell which rule to delete \u2014 please give its pattern." };
  const { deleted, error } = await deleteRuleByPattern(supabase, pattern);
  if (error) {
    console.error("Chat rule delete error:", error);
    return { ok: false, reply: "Sorry, I couldn't delete that rule." };
  }
  if (!deleted) return { ok: false, reply: `I couldn't find a rule for "${pattern}", so nothing was deleted.` };
  return {
    ok: true,
    output: {
      success: true,
      deleted_rule: { merchant_pattern: deleted.merchant_pattern, category: deleted.category },
      note: "Existing transactions keep their categories; only future ones are affected."
    }
  };
}
