import { normalizeForMatch } from "./accounts";
import { isMissingColumnError, isMissingRelationError, kindOf, personOf, summarizeByKind } from "./kinds";
import { pickRule } from "./rules";
import { people } from "../routes/people";

export const PEOPLE_NEED_SQL = "People need database/alter-people.sql to be run first";
var MAX_PERSON_NAME = 40;
var norm2 = (v) => v.trim().toLowerCase();
var round23 = (n) => Math.round(n * 100) / 100;
var PEOPLE_IDENTIFIERS_NEED_SQL = "Names in bank alerts need database/alter-people-identifiers.sql to be run first";
export function describeBalance(name, balance) {
  const n = Math.abs(Math.round(balance * 100) / 100).toLocaleString("en-US");
  if (Math.round(balance * 100) === 0) return `Settled with ${name}`;
  return balance > 0 ? `${name} owes you PKR ${n}` : `You owe ${name} PKR ${n}`;
}
function matchPersonByIdentifier(people2, texts) {
  const haystack = ` ${texts.filter(Boolean).map((t) => normalizeForMatch(String(t))).join(" ")} `;
  for (const person of people2) {
    for (const raw2 of person.identifiers ?? []) {
      const id = normalizeForMatch(raw2);
      if (id.length >= 3 && haystack.includes(` ${id} `)) return person;
    }
  }
  return null;
}
export async function listPeople(supabase) {
  try {
    const { data, error } = await supabase.from("people").select("*").order("name");
    if (error) return [];
    return data ?? [];
  } catch {
    return [];
  }
}
export async function resolvePersonName(supabase, input) {
  if (input === null || input === void 0) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, status: 400, error: 'person must be a name, "me" or null' };
  const name = input.trim();
  if (name === "" || norm2(name) === "me") return { ok: true, value: null };
  const people2 = await listPeople(supabase);
  const found = people2.find((p) => norm2(p.name) === norm2(name));
  if (!found) {
    const known = people2.map((p) => p.name).join(", ");
    return { ok: false, status: 400, error: `No person called '${name}'${known ? ` (people: ${known})` : "; add them first (People page) or run alter-people.sql"}` };
  }
  return { ok: true, value: found.name };
}
export async function resolveNewPerson(supabase, opts) {
  if (opts.explicit !== void 0) return resolvePersonName(supabase, opts.explicit);
  if (opts.kind === "transfer") return { ok: true, value: null };
  try {
    if (opts.kind === "income") {
      const hit = matchPersonByIdentifier(opts.people ?? await listPeople(supabase), [opts.merchant, opts.merchantRaw, ...opts.texts ?? []]);
      return { ok: true, value: hit ? hit.name : null };
    }
    let rules2 = opts.rules;
    if (!rules2 && opts.merchant) {
      const { data, error } = await supabase.from("rules").select("*");
      rules2 = error ? [] : data ?? [];
    }
    if (rules2 && opts.merchant) {
      const rule = pickRule(rules2, opts.merchant, opts.merchantRaw ?? null);
      if (rule?.person && rule.person.trim()) return { ok: true, value: rule.person.trim() };
    }
    if (opts.merchant || opts.texts) {
      const people2 = opts.people ?? await listPeople(supabase);
      const hit = matchPersonByIdentifier(people2, [opts.merchant, opts.merchantRaw, ...opts.texts ?? []]);
      if (hit) return { ok: true, value: hit.name };
    }
    if (opts.accountId) {
      const { data, error } = await supabase.from("accounts").select("*").eq("id", opts.accountId).maybeSingle();
      const dp = error ? null : data?.default_person;
      if (dp && dp.trim()) return { ok: true, value: dp.trim() };
    }
  } catch {
  }
  return { ok: true, value: null };
}
export async function applyDefaultPeople(supabase, rows2) {
  if (rows2.length === 0) return rows2;
  try {
    const people2 = await listPeople(supabase);
    if (people2.length === 0) return rows2;
    const { data } = await supabase.from("rules").select("*");
    const rules2 = (data ?? []).filter((r) => r.person);
    const out = [];
    for (const row of rows2) {
      const r = row;
      if (r.person !== void 0 || kindOf(r) === "transfer") {
        out.push(row);
        continue;
      }
      if (kindOf(r) === "income") {
        const { merchant, merchant_raw, source_text, notes } = row;
        const hit = matchPersonByIdentifier(people2, [merchant, merchant_raw, source_text, notes]);
        out.push(hit ? { ...row, person: hit.name } : row);
        continue;
      }
      const res = await resolveNewPerson(supabase, { merchant: r.merchant, merchantRaw: r.merchant_raw ?? null, accountId: r.account_id ?? null, kind: "expense", rules: rules2, people: people2, texts: [row.source_text, row.notes] });
      out.push(res.ok && res.value ? { ...row, person: res.value } : row);
    }
    return out;
  } catch {
    return rows2;
  }
}
var MAX_IDENTIFIERS2 = 20;
var MAX_IDENTIFIER_LEN2 = 40;
function cleanIdentifiers(input) {
  if (!Array.isArray(input)) return { ok: false, status: 400, error: "identifiers must be a list of names or handles" };
  const out = [];
  for (const raw2 of input) {
    if (typeof raw2 !== "string") return { ok: false, status: 400, error: "identifiers must be a list of names or handles" };
    const id = raw2.trim().toLowerCase();
    if (!id) continue;
    if (id.length > MAX_IDENTIFIER_LEN2) return { ok: false, status: 400, error: `each identifier must be ${MAX_IDENTIFIER_LEN2} characters or fewer` };
    if (!out.includes(id)) out.push(id);
  }
  if (out.length > MAX_IDENTIFIERS2) return { ok: false, status: 400, error: `at most ${MAX_IDENTIFIERS2} identifiers` };
  return { ok: true, value: out };
}
export async function setPersonIdentifiers(supabase, nameIn, raw2) {
  const ids = cleanIdentifiers(raw2);
  if (!ids.ok) return ids;
  const people2 = await listPeople(supabase);
  const row = people2.find((x) => norm2(x.name) === norm2(nameIn));
  if (!row) return { ok: false, status: 404, error: `No person called '${nameIn.trim()}'` };
  const { data, error } = await supabase.from("people").update({ identifiers: ids.value }).eq("id", row.id).select().single();
  if (error || !data) {
    if (isMissingColumnError(error)) return { ok: false, status: 400, error: PEOPLE_IDENTIFIERS_NEED_SQL };
    return { ok: false, status: 500, error: "Failed to save the names" };
  }
  return { ok: true, value: data };
}
export async function createPerson(supabase, nameIn, userId) {
  const name = typeof nameIn === "string" ? nameIn.trim() : "";
  if (name.length < 1 || name.length > MAX_PERSON_NAME) return { ok: false, status: 400, error: `name must be 1 to ${MAX_PERSON_NAME} characters` };
  if (norm2(name) === "me" || norm2(name) === "all") return { ok: false, status: 400, error: `'${name}' is reserved` };
  const { data, error } = await supabase.from("people").insert({ name, ...userId ? { user_id: userId } : {} }).select().single();
  if (error) {
    if (isMissingRelationError(error)) return { ok: false, status: 400, error: PEOPLE_NEED_SQL };
    if (error.code === "23505") return { ok: false, status: 409, error: `A person called '${name}' already exists` };
    return { ok: false, status: 500, error: "Failed to add the person" };
  }
  return { ok: true, value: data };
}
async function updateWhere(supabase, table, column, oldName, newValue) {
  const { error } = await supabase.from(table).update({ [column]: newValue }).eq(column, oldName);
  if (error && !isMissingColumnError(error) && !isMissingRelationError(error)) throw new Error(`Failed to update ${table}`);
}
export async function renamePerson(supabase, current, nextIn) {
  const next = typeof nextIn === "string" ? nextIn.trim() : "";
  if (next.length < 1 || next.length > MAX_PERSON_NAME) return { ok: false, status: 400, error: `name must be 1 to ${MAX_PERSON_NAME} characters` };
  if (norm2(next) === "me" || norm2(next) === "all") return { ok: false, status: 400, error: `'${next}' is reserved` };
  const people2 = await listPeople(supabase);
  const row = people2.find((p) => norm2(p.name) === norm2(current));
  if (!row) return { ok: false, status: 404, error: `No person called '${current.trim()}'` };
  if (people2.some((p) => p.id !== row.id && norm2(p.name) === norm2(next))) return { ok: false, status: 409, error: `A person called '${next}' already exists` };
  const oldName = row.name;
  try {
    const { data, error } = await supabase.from("people").update({ name: next }).eq("id", row.id).select().single();
    if (error || !data) return { ok: false, status: 500, error: "Failed to rename the person" };
    await updateWhere(supabase, "transactions", "person", oldName, next);
    await updateWhere(supabase, "accounts", "default_person", oldName, next);
    await updateWhere(supabase, "rules", "person", oldName, next);
    return { ok: true, value: data };
  } catch (err) {
    return { ok: false, status: 500, error: err instanceof Error ? err.message : "Failed to rename the person" };
  }
}
async function loadTaggedRows(supabase) {
  const { data, error } = await supabase.from("transactions").select("amount, kind, person, date").not("person", "is", null).limit(1e4);
  if (error) return [];
  return data ?? [];
}
export function balancesFrom(people2, rows2) {
  return people2.map((p) => {
    let spent = 0;
    let repaid = 0;
    let count = 0;
    for (const r of rows2) {
      if (!r.person || norm2(r.person) !== norm2(p.name)) continue;
      count++;
      const amount = Number(r.amount);
      if (kindOf(r) === "income") repaid += amount;
      else if (kindOf(r) === "expense") spent += amount;
    }
    return { name: p.name, total_spent_for: round23(spent), total_repaid: round23(repaid), balance_owed: round23(spent - repaid), balance_text: describeBalance(p.name, round23(spent - repaid)), transaction_count: count };
  });
}
export async function loadBalances(supabase) {
  const people2 = await listPeople(supabase);
  if (people2.length === 0) return [];
  return balancesFrom(people2, await loadTaggedRows(supabase));
}
export async function peopleSummary(supabase, from, to) {
  const people2 = await listPeople(supabase);
  let q = supabase.from("transactions").select("amount, category, kind, person, date").order("date", { ascending: false }).limit(5e3);
  if (from) q = q.gte("date", from);
  if (to) q = q.lte("date", to);
  let res = await q;
  if (res.error && isMissingColumnError(res.error)) {
    let q2 = supabase.from("transactions").select("amount, category, kind, date").limit(5e3);
    if (from) q2 = q2.gte("date", from);
    if (to) q2 = q2.lte("date", to);
    res = await q2;
  }
  const rows2 = res.data ?? [];
  const summary = summarizeByKind(rows2);
  const balances = balancesFrom(people2, await loadTaggedRows(supabase));
  return {
    from,
    to,
    own: { spent: summary.total_amount, income: summary.income_total, transfers: summary.transfer_total, by_category: summary.by_category },
    people: balances.map((b) => {
      const w = Object.entries(summary.by_person).find(([n]) => norm2(n) === norm2(b.name))?.[1];
      const windowCount = rows2.filter((r) => personOf(r) !== null && norm2(personOf(r)) === norm2(b.name)).length;
      return { ...b, spent_for: w?.spent_for ?? 0, repaid: w?.repaid ?? 0, window_count: windowCount };
    })
  };
}
export async function deletePerson(supabase, nameIn, confirm) {
  const people2 = await listPeople(supabase);
  const row = people2.find((p) => norm2(p.name) === norm2(nameIn));
  if (!row) return { ok: false, status: 404, error: `No person called '${nameIn.trim()}'` };
  const [balance] = balancesFrom([row], await loadTaggedRows(supabase));
  const summary = {
    name: row.name,
    balance_owed: balance.balance_owed,
    balance_text: balance.balance_text,
    transaction_count: balance.transaction_count,
    note: "Their tagged transactions (and repayments) are untagged and become YOUR OWN spending and income, which changes your totals and budgets. Defaults on accounts and rules for them are cleared."
  };
  if ((summary.transaction_count > 0 || summary.balance_owed !== 0) && !confirm) {
    return { ok: false, status: 409, error: `'${row.name}' has transactions or a balance; confirm to delete`, summary };
  }
  try {
    await updateWhere(supabase, "transactions", "person", row.name, null);
    await updateWhere(supabase, "accounts", "default_person", row.name, null);
    await updateWhere(supabase, "rules", "person", row.name, null);
    const { error } = await supabase.from("people").delete().eq("id", row.id);
    if (error) return { ok: false, status: 500, error: "Failed to delete the person" };
  } catch (err) {
    return { ok: false, status: 500, error: err instanceof Error ? err.message : "Failed to delete the person" };
  }
  return { ok: true, value: { ...summary, deleted: true } };
}
export function personColumnError(error) {
  return isMissingColumnError(error) || isMissingRelationError(error) ? PEOPLE_NEED_SQL : null;
}
