import { monthKey } from "./months";

export const MAX_REPEAT_EVERY = 120;
export function effectiveRepeat(a) {
  const n = Number(a?.repeat_every_months);
  if (Number.isInteger(n) && n > 1) return Math.min(n, MAX_REPEAT_EVERY);
  return a?.recurrence === "yearly" ? 12 : 1;
}
export function repeatHitsMonth(n, startMonth, month) {
  if (n <= 1) return true;
  if (!startMonth) return false;
  const gap = monthKey(month) - monthKey(startMonth);
  return gap >= 0 && gap % n === 0;
}
export function repeatWrite(newN, existing) {
  const out = {};
  const hadRepeatColumnValue = Number(existing?.repeat_every_months) > 1;
  if (newN > 1 && newN !== 12) out.repeat_every_months = newN;
  else if (hadRepeatColumnValue) out.repeat_every_months = 1;
  if (newN === 12) out.recurrence = "yearly";
  else if (existing?.recurrence === "yearly") out.recurrence = "monthly";
  return out;
}
export function repeatLabel(n) {
  return n === 1 ? "every month" : n === 12 ? "every year" : `every ${n} months`;
}
