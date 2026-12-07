import { effectiveBudgets } from "./actuals";
import { MAX_MONTHLY_BUDGET, upsertBudget } from "./budgets";
import { CATEGORIES } from "./gemini";
import { DEFAULT_EXPENSE_CATEGORY, DEFAULT_INCOME_CATEGORY, INCOME_CATEGORIES, TRANSFER_CATEGORY, incomeCategoryNames, isMissingColumnError, kindOf } from "./kinds";
import { karachiMonthStart } from "./months";
import { textMatchesPattern } from "./rules";
import { MAX_CATEGORY_LEN, MAX_PATTERN_LEN, executeApply, fetchAllTransactions, planApplyOnly } from "./rulesAdmin";

var MAX_DESCRIPTION_LEN = 200;
var MAX_KEYWORDS = 30;
var TX_CATEGORY_SAMPLE = 1e3;
var TX_COUNT_PAGE = 1e3;
var TX_COUNT_MAX_PAGES = 20;
function norm4(value) {
  return value.trim().toLowerCase();
}
async function loadSources(supabase, mode, preloaded = {}) {
  let warned = false;
  const warn = (what, err) => {
    if (warned) return;
    warned = true;
    const detail = err && typeof err === "object" && "message" in err ? String(err.message) : "";
    console.warn(`Categories: could not read ${what}${detail ? ` (${detail})` : ""}; continuing without it`);
  };
  const tableP = (async () => {
    if (preloaded.tableRows) return preloaded.tableRows;
    try {
      const { data, error } = await supabase.from("categories").select("*");
      if (error) {
        warn("the categories table", error);
        return [];
      }
      return data ?? [];
    } catch (err) {
      warn("the categories table", err);
      return [];
    }
  })();
  const budgetsP = (async () => {
    if (preloaded.budgets) return preloaded.budgets;
    try {
      const { data, error } = await supabase.from("budgets").select("category, monthly_limit");
      if (error) {
        warn("budgets", error);
        return [];
      }
      return data ?? [];
    } catch (err) {
      warn("budgets", err);
      return [];
    }
  })();
  const rulesP = (async () => {
    if (preloaded.rules) return preloaded.rules.map((r) => r.category);
    try {
      const { data, error } = await supabase.from("rules").select("category");
      if (error) {
        warn("rules", error);
        return [];
      }
      return (data ?? []).map((r) => r.category);
    } catch (err) {
      warn("rules", err);
      return [];
    }
  })();
  const txP = (async () => {
    if (mode === "sample" && preloaded.transactions) return preloaded.transactions.map((r) => ({ category: r.category ?? "", kind: kindOf(r) }));
    const fetchPage = async (from) => {
      const build = (cols) => {
        const q = supabase.from("transactions").select(cols);
        return from === null ? q.order("created_at", { ascending: false }).limit(TX_CATEGORY_SAMPLE) : q.order("id").range(from, from + TX_COUNT_PAGE - 1);
      };
      let res = await build("category, kind");
      if (res.error && isMissingColumnError(res.error)) res = await build("category");
      return res;
    };
    const toRows = (data) => (data ?? []).map((r) => ({
      category: r.category ?? "",
      kind: kindOf(r)
    }));
    try {
      if (mode === "sample") {
        const { data, error } = await fetchPage(null);
        if (error) {
          warn("transactions", error);
          return [];
        }
        return toRows(data);
      }
      const out = [];
      for (let page = 0; page < TX_COUNT_MAX_PAGES; page++) {
        const { data, error } = await fetchPage(page * TX_COUNT_PAGE);
        if (error) {
          warn("transactions", error);
          break;
        }
        const rows2 = toRows(data);
        out.push(...rows2);
        if (rows2.length < TX_COUNT_PAGE) break;
      }
      return out;
    } catch (err) {
      warn("transactions", err);
      return [];
    }
  })();
  const limitsP = (async () => {
    if (mode !== "all") return [];
    try {
      return await effectiveBudgets(supabase, karachiMonthStart(new Date()));
    } catch (err) {
      warn("plan budgets", err);
      return [];
    }
  })();
  const [tableRows, budgetRows, limitRows, ruleCategories, transactions2] = await Promise.all([tableP, budgetsP, limitsP, rulesP, txP]);
  return { tableRows, budgetRows, limitRows, ruleCategories, transactions: transactions2 };
}
var normName = (v) => v.trim().toLowerCase();
function kindSetsOf(sources) {
  return {
    income: sources.tableRows.filter((r) => r.kind === "income").map((r) => r.name),
    expense: sources.tableRows.filter((r) => r.kind !== "income").map((r) => r.name)
  };
}
function incomeKeys(sources) {
  const sets = kindSetsOf(sources);
  const expense = new Set(sets.expense.map(normName));
  const keys = new Set(sets.income.map(normName));
  for (const n of INCOME_CATEGORIES) if (!expense.has(normName(n))) keys.add(normName(n));
  return keys;
}
function unionCategories(sources, kind = "expense") {
  const out = [];
  const seen = new Set();
  const income = incomeKeys(sources);
  const lists = kind === "income" ? [
    sources.tableRows.filter((r) => r.kind === "income").map((r) => r.name),
    INCOME_CATEGORIES,
    sources.transactions.filter((t) => t.kind === "income").map((t) => t.category)
  ] : [
    sources.tableRows.filter((r) => r.kind !== "income").map((r) => r.name),
    CATEGORIES,
    sources.budgetRows.map((b) => b.category),
    sources.ruleCategories,
    sources.transactions.filter((t) => t.kind === "expense").map((t) => t.category)
  ];
  for (const list of lists) {
    for (const raw2 of list) {
      const name = (raw2 ?? "").trim();
      const key = name.toLowerCase();
      if (!name || key === "uncategorized" || key === normName(TRANSFER_CATEGORY) || seen.has(key)) continue;
      if (kind === "expense" && income.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}
export async function getKnownCategories(supabase, preloaded = {}) {
  return unionCategories(await loadSources(supabase, "sample", preloaded));
}
export async function getKnownIncomeCategories(supabase) {
  return incomeCategoryNames(await loadCategoryKindSets(supabase));
}
export async function loadCategoryKindSets(supabase) {
  try {
    const { data, error } = await supabase.from("categories").select("*");
    if (error) return { income: [], expense: [] };
    const rows2 = data ?? [];
    return {
      income: rows2.filter((r) => r.kind === "income").map((r) => r.name),
      expense: rows2.filter((r) => r.kind !== "income").map((r) => r.name)
    };
  } catch {
    return { income: [], expense: [] };
  }
}
export async function listCategorySummaries(supabase) {
  const sources = await loadSources(supabase, "all");
  const descriptions = new Map(sources.tableRows.map((r) => [norm4(r.name), r.description ?? null]));
  const budgets2 = new Map();
  for (const b of sources.limitRows) budgets2.set(norm4(b.category), Number(b.monthly_limit));
  const ruleCounts = new Map();
  for (const c of sources.ruleCategories) ruleCounts.set(norm4(c), (ruleCounts.get(norm4(c)) ?? 0) + 1);
  const fixed = new Set(CATEGORIES.map(norm4));
  const fixedIncome = new Set(INCOME_CATEGORIES.map(norm4));
  const build = (kind) => {
    const txCounts = new Map();
    for (const t of sources.transactions) {
      if (t.kind === kind) txCounts.set(norm4(t.category), (txCounts.get(norm4(t.category)) ?? 0) + 1);
    }
    return unionCategories(sources, kind).map((name) => {
      const key = norm4(name);
      return {
        name,
        description: descriptions.get(key) ?? null,
        budget_limit: kind === "expense" && budgets2.has(key) ? budgets2.get(key) : null,
        rule_count: kind === "expense" ? ruleCounts.get(key) ?? 0 : 0,
        transaction_count: txCounts.get(key) ?? 0,
        is_fixed: kind === "expense" ? fixed.has(key) : fixedIncome.has(key),
        is_builtin: isBuiltinCategory(name),
        kind
      };
    });
  };
  return [...build("expense"), ...build("income")].sort((a, b) => a.name.localeCompare(b.name, void 0, { sensitivity: "base" }));
}
function canonicalCategory(known, input) {
  const key = norm4(input);
  return known.find((k) => norm4(k) === key) ?? input.trim();
}
function parseCreateCategoryInput(input) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > MAX_CATEGORY_LEN) return { ok: false, error: `name must be 1 to ${MAX_CATEGORY_LEN} characters` };
  if (norm4(name) === "uncategorized") return { ok: false, error: "'Uncategorized' is reserved and cannot be created as a category" };
  if (norm4(name) === norm4(TRANSFER_CATEGORY)) return { ok: false, error: "'Transfer' is reserved for transfers and cannot be created as a category" };
  let kind = "expense";
  if (input.kind !== void 0 && input.kind !== null && input.kind !== "") {
    if (input.kind !== "expense" && input.kind !== "income") return { ok: false, error: "kind must be 'expense' or 'income'" };
    kind = input.kind;
  }
  let description;
  if (input.description === void 0) description = void 0;
  else if (input.description === null) description = null;
  else if (typeof input.description !== "string") return { ok: false, error: "description must be text" };
  else {
    const d = input.description.trim();
    if (d.length > MAX_DESCRIPTION_LEN) return { ok: false, error: `description must be ${MAX_DESCRIPTION_LEN} characters or fewer` };
    description = d === "" ? null : d;
  }
  let monthlyBudget = null;
  if (input.monthly_budget !== void 0 && input.monthly_budget !== null && input.monthly_budget !== "") {
    const n = typeof input.monthly_budget === "number" || typeof input.monthly_budget === "string" ? Number(input.monthly_budget) : NaN;
    if (!Number.isFinite(n) || n <= 0 || n >= MAX_MONTHLY_BUDGET) {
      return { ok: false, error: `monthly_budget must be a number greater than 0 and below ${MAX_MONTHLY_BUDGET}` };
    }
    monthlyBudget = n;
  }
  let rawKeywords = [];
  if (input.keywords !== void 0 && input.keywords !== null) {
    if (Array.isArray(input.keywords)) rawKeywords = input.keywords;
    else if (typeof input.keywords === "string") rawKeywords = input.keywords.split(",");
    else return { ok: false, error: "keywords must be a list of text values" };
  }
  const keywords = [];
  for (const k of rawKeywords) {
    if (typeof k !== "string") return { ok: false, error: "keywords must be a list of text values" };
    const kw = k.trim().toLowerCase();
    if (!kw) continue;
    if (kw.length > MAX_PATTERN_LEN) return { ok: false, error: `each keyword must be ${MAX_PATTERN_LEN} characters or fewer` };
    if (!keywords.includes(kw)) keywords.push(kw);
  }
  if (keywords.length > MAX_KEYWORDS) return { ok: false, error: `at most ${MAX_KEYWORDS} keywords are allowed` };
  let apply = "none";
  if (input.apply_to_existing !== void 0 && input.apply_to_existing !== null && input.apply_to_existing !== "") {
    const v = typeof input.apply_to_existing === "string" ? input.apply_to_existing.trim().toLowerCase() : "";
    if (v !== "none" && v !== "uncategorized" && v !== "all") return { ok: false, error: "apply_to_existing must be 'none', 'uncategorized' or 'all'" };
    apply = v;
  }
  if (kind === "income") {
    if (monthlyBudget !== null) return { ok: false, error: "Income categories have no budget" };
    if (keywords.length > 0) return { ok: false, error: "Rules only categorize expenses, so an income category cannot have keywords" };
  }
  return { ok: true, value: { name, kind, description, monthlyBudget, keywords, apply, overwrite: input.overwrite_existing_rules === true } };
}
function planKeywords(patterns, category, txns, scope) {
  const matchedIds = new Set();
  const changedIds = new Set();
  const samples = [];
  for (const merchant_pattern of patterns) {
    const plan = planApplyOnly({ merchant_pattern, category }, txns, scope);
    for (const t of txns) if (textMatchesPattern(merchant_pattern, t.merchant, t.merchant_raw)) matchedIds.add(t.id);
    const ids = plan.updatesByCategory.get(category) ?? [];
    for (const id of ids) changedIds.add(id);
    for (const s of plan.samples) if (samples.length < 10 && !samples.some((x) => x.id === s.id)) samples.push(s);
  }
  return {
    matched: matchedIds.size,
    changed: changedIds.size,
    samples,
    updatesByCategory: changedIds.size > 0 ? new Map([[category, [...changedIds]]]) : new Map()
  };
}
export async function createCategoryWithRules(supabase, input) {
  const parsed = parseCreateCategoryInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };
  const { name, kind, description, monthlyBudget, keywords, apply, overwrite } = parsed.value;
  const sources = await loadSources(supabase, "sample");
  const known = unionCategories(sources, kind);
  const otherKind = unionCategories(sources, kind === "income" ? "expense" : "income");
  if (otherKind.some((k) => norm4(k) === norm4(name))) {
    return { ok: false, error: `'${name}' already exists as ${kind === "income" ? "an expense" : "an income"} category`, status: 400 };
  }
  const category = canonicalCategory(known, name);
  const createdCategory = !known.some((k) => norm4(k) === norm4(category));
  const existingRow = sources.tableRows.find((r) => norm4(r.name) === norm4(category));
  if (existingRow) {
    if (description !== void 0 && description !== existingRow.description) {
      const { error } = await supabase.from("categories").update({ description }).eq("id", existingRow.id);
      if (error) {
        console.error("Category update error:", error);
        return { ok: false, error: "Could not save the category", status: 500 };
      }
    }
  } else {
    const { error } = await supabase.from("categories").insert({
      name: category,
      description: description ?? null,
      ...kind === "income" ? { kind } : {},
      ...input.user_id ? { user_id: input.user_id } : {}
    });
    if (error) {
      console.error("Category insert error:", error);
      return {
        ok: false,
        error: "Could not save the category (has database/schema-categories.sql been run?)",
        status: 500
      };
    }
  }
  const output = {
    success: true,
    category,
    kind,
    created_category: createdCategory,
    description: description === void 0 ? existingRow?.description ?? null : description,
    budget: null,
    rules_created: [],
    rules_updated: [],
    rules_unchanged: [],
    conflicts: [],
    rule_errors: [],
    applied: null
  };
  if (monthlyBudget !== null) {
    const { error } = await upsertBudget(supabase, category, monthlyBudget, input.user_id);
    if (error) {
      console.error("Category budget upsert error:", error);
      output.budget_error = "The category was saved, but the monthly budget could not be saved.";
    } else {
      output.budget = { monthly_limit: monthlyBudget };
    }
  }
  const patternsToApply = [];
  if (keywords.length > 0) {
    const { data: ruleData, error: ruleListError } = await supabase.from("rules").select("*");
    if (ruleListError) {
      console.error("Category rules list error:", ruleListError);
      output.rule_errors = keywords.map((pattern) => ({ pattern, error: "Could not read existing rules" }));
      return { ok: true, output };
    }
    const byPattern = new Map((ruleData ?? []).map((r) => [norm4(r.merchant_pattern), r]));
    const toInsert = [];
    for (const pattern of keywords) {
      const existing = byPattern.get(pattern);
      if (!existing) {
        toInsert.push(pattern);
      } else if (norm4(existing.category) === norm4(category)) {
        output.rules_unchanged.push(pattern);
        patternsToApply.push(pattern);
      } else if (!overwrite) {
        output.conflicts.push({ pattern, existing_category: existing.category });
      } else {
        const { error } = await supabase.from("rules").update({ category }).eq("id", existing.id);
        if (error) {
          console.error("Category rule overwrite error:", error);
          output.rule_errors.push({ pattern, error: "Could not update this rule" });
        } else {
          output.rules_updated.push({ pattern, previous_category: existing.category });
          patternsToApply.push(pattern);
        }
      }
    }
    if (toInsert.length > 0) {
      const { error } = await supabase.from("rules").insert(toInsert.map((merchant_pattern) => ({
        merchant_pattern,
        category,
        ...input.user_id ? { user_id: input.user_id } : {}
      })));
      if (error) {
        console.error("Category rules insert error:", error);
        output.rule_errors.push(...toInsert.map((pattern) => ({ pattern, error: "Could not create this rule" })));
      } else {
        output.rules_created.push(...toInsert);
        patternsToApply.push(...toInsert);
      }
    }
  }
  if (apply !== "none" && patternsToApply.length > 0) {
    const scope = apply;
    try {
      const txns = await fetchAllTransactions(supabase);
      if (txns.error) throw txns.error;
      const plan = planKeywords(patternsToApply, category, txns.data, scope);
      const { error } = await executeApply(supabase, plan);
      if (error) throw error;
      output.applied = { scope, matched: plan.matched, changed: plan.changed, samples: plan.samples };
    } catch (err) {
      console.error("Category apply error:", err);
      output.apply_error = "The category and rules were saved, but updating existing transactions failed.";
    }
  }
  return { ok: true, output };
}
var adminFail = (status, error) => ({
  ok: false,
  status,
  error
});
var BUILTIN_KEYS = new Set([...CATEGORIES, ...INCOME_CATEGORIES, DEFAULT_EXPENSE_CATEGORY, "Other", TRANSFER_CATEGORY].map(norm4));
function isBuiltinCategory(name) {
  return BUILTIN_KEYS.has(norm4(name));
}
function builtinSpelling(name) {
  const key = norm4(name);
  return [...CATEGORIES, ...INCOME_CATEGORIES, DEFAULT_EXPENSE_CATEGORY, TRANSFER_CATEGORY].find((n) => norm4(n) === key) ?? null;
}
var ID_CHUNK = 200;
var TX_PAGE = 1e3;
async function loadWorld(supabase) {
  const [tableRows, budgets2, rules2] = await Promise.all([
    supabase.from("categories").select("*"),
    supabase.from("budgets").select("*"),
    supabase.from("rules").select("id, category")
  ]);
  if (budgets2.error || rules2.error) {
    console.error("Category admin load error:", budgets2.error ?? rules2.error);
    return adminFail(500, "Could not read budgets and rules");
  }
  return {
    ok: true,
    output: {
      tableRows: tableRows.error ? [] : tableRows.data ?? [],
      budgets: budgets2.data ?? [],
      rules: rules2.data ?? []
    }
  };
}
function ilikePattern(name) {
  return name.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");
}
async function fetchTxRefs(supabase, name) {
  const key = norm4(name);
  const pattern = ilikePattern(name.trim());
  const out = [];
  let withKind = true;
  for (let from = 0; ; from += TX_PAGE) {
    const page = () => supabase.from("transactions").select(withKind ? "id, category, kind" : "id, category").ilike("category", pattern).order("id").range(from, from + TX_PAGE - 1);
    let res = await page();
    if (res.error && withKind && isMissingColumnError(res.error)) {
      withKind = false;
      res = await page();
    }
    if (res.error) {
      console.error("Category transactions lookup error:", res.error);
      return adminFail(500, "Could not read transactions");
    }
    const rows2 = res.data ?? [];
    for (const r of rows2) {
      if (norm4(r.category ?? "") === key) out.push({ id: r.id, category: r.category ?? "", kind: kindOf(r) });
    }
    if (rows2.length < TX_PAGE) break;
  }
  return { ok: true, output: out };
}
async function inspectCategory(supabase, world, input) {
  const key = norm4(input);
  const row = world.tableRows.find((r) => norm4(r.name) === key) ?? null;
  const budget = world.budgets.find((b) => norm4(b.category) === key) ?? null;
  const rules2 = world.rules.filter((r) => norm4(r.category) === key);
  const refs = await fetchTxRefs(supabase, input);
  if (!refs.ok) return refs;
  const builtin = isBuiltinCategory(input);
  const fixedIncome = INCOME_CATEGORIES.some((n) => norm4(n) === key);
  const incomeRefs = refs.output.filter((t) => t.kind === "income").length;
  const expenseRefs = refs.output.filter((t) => t.kind === "expense").length;
  let kind;
  if (row) kind = row.kind === "income" ? "income" : "expense";
  else if (fixedIncome) kind = "income";
  else if (budget || rules2.length > 0) kind = "expense";
  else kind = incomeRefs > 0 && expenseRefs === 0 ? "income" : "expense";
  const txIds = refs.output.filter((t) => t.kind === kind).map((t) => t.id);
  const name = row?.name ?? budget?.category ?? rules2[0]?.category ?? builtinSpelling(input) ?? refs.output[0]?.category ?? input.trim();
  return {
    ok: true,
    output: {
      name: name.trim(),
      kind,
      builtin,
      exists: builtin || !!row || !!budget || rules2.length > 0 || txIds.length > 0,
      row,
      budget,
      ruleIds: rules2.map((r) => r.id),
      txIds
    }
  };
}
async function updateByIds(supabase, table, ids, patch) {
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { error } = await supabase.from(table).update(patch).in("id", ids.slice(i, i + ID_CHUNK));
    if (error) return error;
  }
  return null;
}
async function deleteRulesByIds(supabase, ids) {
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { error } = await supabase.from("rules").delete().in("id", ids.slice(i, i + ID_CHUNK));
    if (error) return error;
  }
  return null;
}
var PARTIAL_ERROR = "The change stopped part-way. Nothing was lost; repeat the request to finish it.";
export async function categoryImpact(supabase, nameIn) {
  if (nameIn.trim() === "") return adminFail(400, "Category name is required");
  const world = await loadWorld(supabase);
  if (!world.ok) return world;
  const state = await inspectCategory(supabase, world.output, nameIn);
  if (!state.ok) return state;
  const s = state.output;
  if (!s.exists) return adminFail(404, `No category called '${nameIn.trim()}'`);
  return {
    ok: true,
    output: {
      name: s.name,
      kind: s.kind,
      transactions: s.txIds.length,
      rules: s.ruleIds.length,
      budget_limit: s.budget ? Number(s.budget.monthly_limit) : null,
      is_builtin: s.builtin
    }
  };
}
export async function renameCategory(supabase, nameIn, input) {
  const sourceInput = nameIn.trim();
  if (sourceInput === "") return adminFail(400, "Category name is required");
  let newName;
  if (input.name !== void 0) {
    if (typeof input.name !== "string") return adminFail(400, "name must be text");
    newName = input.name.trim();
    if (newName.length < 1 || newName.length > MAX_CATEGORY_LEN) return adminFail(400, `name must be 1 to ${MAX_CATEGORY_LEN} characters`);
    if (norm4(newName) === norm4(DEFAULT_EXPENSE_CATEGORY)) return adminFail(400, "'Uncategorized' is reserved and cannot be used as a category name");
    if (norm4(newName) === norm4(TRANSFER_CATEGORY)) return adminFail(400, "'Transfer' is reserved for transfers and cannot be used as a category name");
  }
  let description;
  if (input.description === void 0) description = void 0;
  else if (input.description === null) description = null;
  else if (typeof input.description !== "string") return adminFail(400, "description must be text");
  else {
    const d = input.description.trim();
    if (d.length > MAX_DESCRIPTION_LEN) return adminFail(400, `description must be ${MAX_DESCRIPTION_LEN} characters or fewer`);
    description = d === "" ? null : d;
  }
  if (input.merge !== void 0 && typeof input.merge !== "boolean") return adminFail(400, "merge must be true or false");
  const merge = input.merge === true;
  if (newName === void 0 && description === void 0) return adminFail(400, "Provide name and/or description");
  const world = await loadWorld(supabase);
  if (!world.ok) return world;
  const srcRes = await inspectCategory(supabase, world.output, sourceInput);
  if (!srcRes.ok) return srcRes;
  const src = srcRes.output;
  if (!src.exists) return adminFail(404, `No category called '${sourceInput}'`);
  const nameChanges = newName !== void 0 && newName !== src.name;
  const output = {
    success: true,
    name: src.name,
    previous_name: src.name,
    kind: src.kind,
    merged: false,
    transactions_updated: 0,
    rules_updated: 0,
    budget: "none",
    dropped_budget_limit: null
  };
  if (nameChanges && src.builtin) {
    return adminFail(400, `'${src.name}' is a built-in category and cannot be renamed`);
  }
  const writeRow = async (rowName) => {
    const patch = { name: rowName, ...description !== void 0 ? { description } : {} };
    const res = src.row ? await supabase.from("categories").update(patch).eq("id", src.row.id) : await supabase.from("categories").insert({ name: rowName, description: description ?? null, ...src.kind === "income" ? { kind: "income" } : {} });
    if (res.error) {
      console.error("Category row write error:", res.error);
      return adminFail(500, "Could not save the category (has database/schema-categories.sql been run?)");
    }
    return { ok: true, output: null };
  };
  if (!nameChanges) {
    if (description === void 0) return { ok: true, output };
    const wrote2 = await writeRow(src.name);
    return wrote2.ok ? { ok: true, output } : wrote2;
  }
  const target = newName;
  const caseOnly = norm4(target) === norm4(src.name);
  let tgt = null;
  if (!caseOnly) {
    const tgtRes = await inspectCategory(supabase, world.output, target);
    if (!tgtRes.ok) return tgtRes;
    if (tgtRes.output.exists) {
      tgt = tgtRes.output;
      if (tgt.kind !== src.kind) {
        return adminFail(
          400,
          `'${tgt.name}' already exists as ${tgt.kind === "income" ? "an income" : "an expense"} category, so '${src.name}' cannot be merged into it`
        );
      }
      if (!merge) {
        return adminFail(409, `A category called '${tgt.name}' already exists. Merge '${src.name}' into it to move everything across.`);
      }
    }
  }
  if (tgt) {
    const txErr2 = await updateByIds(supabase, "transactions", src.txIds, { category: tgt.name });
    if (txErr2) return adminFail(500, PARTIAL_ERROR);
    const ruleErr2 = await updateByIds(supabase, "rules", src.ruleIds, { category: tgt.name });
    if (ruleErr2) return adminFail(500, PARTIAL_ERROR);
    if (src.budget) {
      const res = tgt.budget ? await supabase.from("budgets").delete().eq("id", src.budget.id) : await supabase.from("budgets").update({ category: tgt.name }).eq("id", src.budget.id);
      if (res.error) return adminFail(500, PARTIAL_ERROR);
      output.budget = tgt.budget ? "dropped" : "moved";
      output.dropped_budget_limit = tgt.budget ? Number(src.budget.monthly_limit) : null;
    }
    if (src.row) {
      const { error } = await supabase.from("categories").delete().eq("id", src.row.id);
      if (error) return adminFail(500, PARTIAL_ERROR);
    }
    return {
      ok: true,
      output: { ...output, name: tgt.name, merged: true, transactions_updated: src.txIds.length, rules_updated: src.ruleIds.length }
    };
  }
  const wrote = await writeRow(target);
  if (!wrote.ok) return wrote;
  if (src.budget) {
    const { error } = await supabase.from("budgets").update({ category: target }).eq("id", src.budget.id);
    if (error) return adminFail(500, PARTIAL_ERROR);
    output.budget = "renamed";
  }
  const ruleErr = await updateByIds(supabase, "rules", src.ruleIds, { category: target });
  if (ruleErr) return adminFail(500, PARTIAL_ERROR);
  const txErr = await updateByIds(supabase, "transactions", src.txIds, { category: target });
  if (txErr) return adminFail(500, PARTIAL_ERROR);
  return { ok: true, output: { ...output, name: target, transactions_updated: src.txIds.length, rules_updated: src.ruleIds.length } };
}
export async function deleteCategory(supabase, nameIn, reassignTo) {
  const sourceInput = nameIn.trim();
  if (sourceInput === "") return adminFail(400, "Category name is required");
  const world = await loadWorld(supabase);
  if (!world.ok) return world;
  const srcRes = await inspectCategory(supabase, world.output, sourceInput);
  if (!srcRes.ok) return srcRes;
  const src = srcRes.output;
  if (src.builtin) return adminFail(400, `'${src.name}' is a built-in category and cannot be deleted`);
  if (!src.exists) return adminFail(404, `No category called '${sourceInput}'`);
  const fallback = src.kind === "income" ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
  let target = fallback;
  const wanted = (reassignTo ?? "").trim();
  if (wanted !== "" && norm4(wanted) !== norm4(fallback)) {
    if (norm4(wanted) === norm4(src.name)) return adminFail(400, "reassign_to must be a different category");
    if (norm4(wanted) === norm4(TRANSFER_CATEGORY)) {
      return adminFail(400, "'Transfer' is reserved for transfers and cannot receive reassigned transactions");
    }
    const tgtRes = await inspectCategory(supabase, world.output, wanted);
    if (!tgtRes.ok) return tgtRes;
    const tgt = tgtRes.output;
    if (!tgt.exists) return adminFail(400, `reassign_to '${wanted}' is not a known category`);
    if (tgt.kind !== src.kind) {
      return adminFail(
        400,
        `reassign_to must be ${src.kind === "income" ? "an income" : "an expense"} category; '${tgt.name}' is ${tgt.kind === "income" ? "an income" : "an expense"} category`
      );
    }
    target = tgt.name;
  }
  const txErr = await updateByIds(supabase, "transactions", src.txIds, { category: target });
  if (txErr) return adminFail(500, PARTIAL_ERROR);
  const ruleErr = await deleteRulesByIds(supabase, src.ruleIds);
  if (ruleErr) return adminFail(500, PARTIAL_ERROR);
  if (src.budget) {
    const { error } = await supabase.from("budgets").delete().eq("id", src.budget.id);
    if (error) return adminFail(500, PARTIAL_ERROR);
  }
  if (src.row) {
    const { error } = await supabase.from("categories").delete().eq("id", src.row.id);
    if (error) return adminFail(500, PARTIAL_ERROR);
  }
  return {
    ok: true,
    output: {
      success: true,
      name: src.name,
      kind: src.kind,
      reassigned_to: target,
      transactions_reassigned: src.txIds.length,
      rules_deleted: src.ruleIds.length,
      budget_deleted: src.budget !== null,
      budget_limit: src.budget ? Number(src.budget.monthly_limit) : null
    }
  };
}
