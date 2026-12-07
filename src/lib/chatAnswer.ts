var MAX_ARRAY_ITEMS = 60;
var MAX_STRING = 400;
var MAX_JSON_CHARS = 3e4;
function compactForModel(value, maxChars = MAX_JSON_CHARS) {
  const text5 = JSON.stringify(value, (_k, v) => {
    if (Array.isArray(v) && v.length > MAX_ARRAY_ITEMS) return [...v.slice(0, MAX_ARRAY_ITEMS), `(${v.length - MAX_ARRAY_ITEMS} more items not shown)`];
    if (typeof v === "string" && v.length > MAX_STRING) return `${v.slice(0, MAX_STRING)}\u2026`;
    return v;
  });
  const s = text5 ?? "null";
  return s.length > maxChars ? `${s.slice(0, maxChars)}\u2026(truncated)` : s;
}
export const ANSWER_SYSTEM_INSTRUCTION = "You are the assistant inside a personal finance app for a user in Pakistan. All amounts are Pakistani rupees (PKR). Reply in plain, friendly language.";
export function buildAnswerPrompt(question, calls, results) {
  const executed = calls.map((c, i) => ({ call: c.name ?? "action", args: c.args ?? {}, result: results[i]?.output ?? results[i] ?? null }));
  return [
    `The user asked: ${question}`,
    "",
    "Data already looked up or done for this question (JSON):",
    compactForModel(executed),
    "",
    "Answer the user's question in plain language using ONLY these results. Give PKR figures with month names, leading with the answer (a total or a clear yes/no). If something the user asked for is not in the results, say what is missing. If a result contains plan_impact, state what changed and its before/after verdict. Never mention tools, functions, keys or JSON, and never reply with just 'Done'."
  ].join("\n");
}
export async function finalAnswer(steps, warn = console.warn) {
  const order2 = steps.readOnly ? [
    ["stateless", steps.stateless],
    ["chat continuation", steps.continueChat]
  ] : [
    ["chat continuation", steps.continueChat],
    ["stateless", steps.stateless]
  ];
  for (const [label2, run] of order2) {
    if (steps.canSpend && !steps.canSpend()) {
      warn(`Chat answer: ${label2} skipped, request budget spent`);
      continue;
    }
    try {
      const text5 = await run() ?? "";
      if (text5.trim()) return text5;
      warn(`Chat answer: ${label2} returned no text`);
    } catch (err) {
      warn(`Chat answer: ${label2} failed`, err);
    }
  }
  return "";
}
