var MAX_HISTORY_ENTRIES = 16;
var MAX_HISTORY_CONTENT = 4e3;
export function buildChatHistory(raw2, message) {
  const valid = [];
  if (Array.isArray(raw2)) {
    for (const entry of raw2) {
      if (!entry || typeof entry !== "object") continue;
      const { role, content } = entry;
      if (role !== "user" && role !== "assistant") continue;
      if (typeof content !== "string") continue;
      const text5 = content.trim().slice(0, MAX_HISTORY_CONTENT);
      if (!text5) continue;
      valid.push({ role, content: text5 });
    }
  }
  const recent = valid.slice(-MAX_HISTORY_ENTRIES);
  while (recent.length > 0 && recent[0].role === "assistant") recent.shift();
  const history = [];
  for (const turn of recent) {
    const last = history[history.length - 1];
    if (last && last.role === turn.role) last.content = `${last.content}
${turn.content}`;
    else history.push({ ...turn });
  }
  let finalMessage = message;
  const tail = history[history.length - 1];
  if (tail && tail.role === "user") {
    history.pop();
    finalMessage = `${tail.content}
${message}`;
  }
  return { history, message: finalMessage };
}
