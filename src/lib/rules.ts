export function textMatchesPattern(pattern, merchant, merchantRaw) {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (merchant.toLowerCase().includes(p)) return true;
  return !!merchantRaw && merchantRaw.toLowerCase().includes(p);
}
export function pickRule(rules2, merchant, merchantRaw) {
  const merchantTrim = merchant.trim();
  const rawTrim = merchantRaw ? merchantRaw.trim() : null;
  let best = null;
  let bestLen = 0;
  for (const rule of rules2) {
    const pattern = rule.merchant_pattern.trim().toLowerCase();
    if (!pattern || !textMatchesPattern(pattern, merchantTrim, rawTrim)) continue;
    const older = best !== null && pattern.length === bestLen && (rule.created_at ?? "") < (best.created_at ?? "");
    if (pattern.length > bestLen || older) {
      best = rule;
      bestLen = pattern.length;
    }
  }
  return best;
}
export function pickCategory(rules2, merchant, merchantRaw) {
  return pickRule(rules2, merchant, merchantRaw)?.category ?? null;
}
export async function matchCategoryForMerchant(supabase, merchant, fallback = "Uncategorized", merchantRaw) {
  const { data: rules2 } = await supabase.from("rules").select("*");
  return pickCategory(rules2 ?? [], merchant, merchantRaw) ?? fallback;
}
