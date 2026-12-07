import { isMissingColumnError, personOf } from "./kinds";
import { karachiToday } from "./months";
import { balancesFrom, createPerson, describeBalance, loadBalances, peopleSummary, personColumnError, resolvePersonName } from "./people";

var ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var MAX_TAG_ROWS = 500;
var text = (v) => typeof v === "string" ? v.trim() : v === void 0 || v === null ? "" : String(v).trim();
var round24 = (n) => Math.round(n * 100) / 100;
var escapeLike = (value) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
export async function addPersonFromChat(db, args, userId) {
  const res = await createPerson(db, args.name, userId);
  if (!res.ok) return { ok: false, reply: `I couldn't add that person: ${res.error}.` };
  return {
    ok: true,
    output: {
      success: true,
      person: res.value.name,
      note: "Money paid to or spent for this person is not your own spending, and money received from them is not your income: both stay out of your totals and budgets and move what they owe you (or you owe them)."
    }
  };
}
export async function tagTransactionsFromChat(db, args) {
  const who = await resolvePersonName(db, args.person === void 0 ? void 0 : text(args.person) || "me");
  if (!who.ok) return { ok: false, reply: `I couldn't tag those: ${who.error}.` };
  if (args.person === void 0 || args.person === null || text(args.person) === "") return { ok: false, reply: 'Who are these for? Give a person name, or "me" to untag.' };
  const ids = Array.isArray(args.ids) ? args.ids.map((x) => text(x)).filter(Boolean) : [];
  const merchant = text(args.merchant_contains);
  const category = text(args.category);
  const from = text(args.from);
  const to = text(args.to);
  if (from && !ISO_DATE_RE.test(from) || to && !ISO_DATE_RE.test(to)) return { ok: false, reply: "Dates must be specific (YYYY-MM-DD). Nothing was changed." };
  if (ids.length === 0 && !merchant && !category && !from && !to) {
    return { ok: false, reply: "Which transactions? Give a merchant, category, date range or ids. Nothing was changed." };
  }
  let q = db.from("transactions").select("id, amount, kind, person");
  if (ids.length > 0) q = q.in("id", ids);
  else {
    q = q.eq("kind", "expense");
    if (merchant) q = q.ilike("merchant", `%${escapeLike(merchant)}%`);
    if (category) q = q.eq("category", category);
    if (from) q = q.gte("date", from);
    if (to) q = q.lte("date", to);
  }
  const found = await q.limit(MAX_TAG_ROWS + 1);
  if (found.error) {
    const needSql = personColumnError(found.error);
    return { ok: false, reply: needSql ?? `Sorry, I couldn't look those up. ${found.error.message}` };
  }
  const rows2 = found.data ?? [];
  if (rows2.length === 0) return { ok: false, reply: "No transactions matched, so nothing was changed." };
  if (rows2.length > MAX_TAG_ROWS) return { ok: false, reply: `More than ${MAX_TAG_ROWS} transactions match; narrow it down (a date range or merchant). Nothing was changed.` };
  const changing = rows2.filter((r) => personOf(r) !== who.value);
  for (let i = 0; i < changing.length; i += 200) {
    const { error } = await db.from("transactions").update({ person: who.value }).in("id", changing.slice(i, i + 200).map((r) => r.id));
    if (error) return { ok: false, reply: personColumnError(error) ?? `Sorry, I couldn't tag them. ${error.message}` };
  }
  return {
    ok: true,
    output: {
      success: true,
      person: who.value ?? "me",
      count: changing.length,
      total: round24(changing.reduce((s, r) => s + Number(r.amount), 0)),
      note: who.value ? `${changing.length} transaction(s) are now for ${who.value}: no longer your own spending (totals, budgets and alerts exclude them).` : `${changing.length} transaction(s) are now your own again and count in your spending.`
    }
  };
}
export async function recordPersonTransferFromChat(db, args, now = new Date(), defaultDirection = "received", userId) {
  const who = await resolvePersonName(db, text(args.person) || void 0);
  if (!who.ok || who.value === null) return { ok: false, reply: who.ok ? "Which person? Give their name." : `I couldn't record that: ${who.error}.` };
  const dirArg = text(args.direction).toLowerCase();
  if (dirArg && dirArg !== "received" && dirArg !== "paid") return { ok: false, reply: "The direction has to be 'received' (they sent you money) or 'paid' (you paid them or paid for them)." };
  const direction = dirArg ? dirArg : defaultDirection;
  const amount = args.amount === void 0 || args.amount === null ? NaN : Number(args.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reply: "An amount above zero is needed." };
  const dateArg = text(args.date);
  if (dateArg && !ISO_DATE_RE.test(dateArg)) return { ok: false, reply: "I couldn't understand that date. Nothing was recorded." };
  const note = text(args.note);
  const received = direction === "received";
  const { data, error } = await db.from("transactions").insert({
    merchant: received ? `Received from ${who.value}` : `Paid to ${who.value}`,
    amount,
    category: received ? "Reimbursement" : "Other",
    date: dateArg || karachiToday(now),
    notes: note || null,
    kind: received ? "income" : "expense",
    person: who.value,
    ...userId ? { user_id: userId } : {}
  }).select().single();
  if (error || !data) return { ok: false, reply: personColumnError(error) ?? `Sorry, I couldn't record that. ${error?.message ?? ""}`.trim() };
  const bal = (await loadBalances(db)).find((x) => x.name === who.value);
  return {
    ok: true,
    output: {
      success: true,
      person: who.value,
      direction,
      amount,
      date: String(data.date),
      balance_owed_after: bal?.balance_owed ?? 0,
      balance_text: bal?.balance_text ?? describeBalance(who.value, 0),
      note: received ? "Not your income: it reduces what they owe you (or adds to what you owe them). Purchases you make with their money for yourself or your family stay your own spending." : "Not your spending: it adds to what they owe you (or settles what you owed them)."
    }
  };
}
export async function recordRepaymentFromChat(db, args, now = new Date(), userId) {
  return recordPersonTransferFromChat(db, { ...args, direction: "received" }, now, "received", userId);
}
export async function getPersonSummaryFromChat(db, args) {
  const from = text(args.from) || null;
  const to = text(args.to) || null;
  if (from && !ISO_DATE_RE.test(from) || to && !ISO_DATE_RE.test(to)) return { ok: false, reply: "Dates must be specific (YYYY-MM-DD)." };
  const summary = await peopleSummary(db, from, to);
  const wanted = text(args.person);
  if (!wanted) return { ok: true, output: { window: { from, to }, your_own: summary.own, people: summary.people, summary_lines: summary.people.map((p) => p.balance_text) } };
  const who = await resolvePersonName(db, wanted);
  if (!who.ok) return { ok: false, reply: who.error };
  if (who.value === null) return { ok: true, output: { window: { from, to }, your_own: summary.own } };
  const entry = summary.people.find((p) => p.name === who.value);
  let q = db.from("transactions").select("id, date, merchant, amount, category, kind").eq("person", who.value).order("date", { ascending: false }).limit(40);
  if (from) q = q.gte("date", from);
  if (to) q = q.lte("date", to);
  const { data, error } = await q;
  if (error && !isMissingColumnError(error)) return { ok: false, reply: "Sorry, I couldn't read their transactions." };
  return { ok: true, output: { window: { from, to }, person: entry ?? null, balance_text: entry?.balance_text ?? null, recent_transactions: data ?? [] } };
}
export function peopleBlockFromRows(people2, tagged) {
  if (people2.length === 0) return "No people yet (all transactions are the user's own).";
  return balancesFrom(people2, tagged).map((b) => `- ${b.balance_text} (paid or spent for them PKR ${b.total_spent_for}, received from them PKR ${b.total_repaid}, ${b.transaction_count} transactions)`).join("\n");
}
