var MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatPKR(amount) {
  const rounded = Math.round(amount);
  return `${rounded < 0 ? "-" : ""}PKR ${Math.abs(rounded).toLocaleString("en-US")}`;
}
export function formatMonthLabel(iso) {
  const [year, month] = iso.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}
export const round25 = (n) => Math.round(n * 100) / 100;
export const round1 = (n) => Math.round(n * 10) / 10;
