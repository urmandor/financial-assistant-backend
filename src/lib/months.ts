export function parseMonth(iso) {
  const [year, month] = iso.split("-").map(Number);
  return { year, month };
}
export function addMonths(iso, count) {
  const { year, month } = parseMonth(iso);
  const zeroBased = month - 1 + count;
  const newYear = year + Math.floor(zeroBased / 12);
  const newMonth = (zeroBased % 12 + 12) % 12;
  return `${newYear}-${String(newMonth + 1).padStart(2, "0")}-01`;
}
export function monthKey(iso) {
  const { year, month } = parseMonth(iso);
  return year * 12 + month;
}
export function currentMonthStart(now) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
var karachiDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});
export function karachiToday(now) {
  return karachiDateFormat.format(now);
}
export function monthStartOf(isoDate) {
  return `${isoDate.slice(0, 7)}-01`;
}
export function karachiMonthStart(now) {
  return monthStartOf(karachiToday(now));
}
export function isValidMonthStart(value) {
  return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value);
}
function utcDayNumber(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
}
export function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function daysBetween(fromIso, toIso) {
  return utcDayNumber(toIso) - utcDayNumber(fromIso);
}
export function daysInMonth(monthIso) {
  const { year, month } = parseMonth(monthIso);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
