export const peso = (n) => `₱${Number(n).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// One line saying how a record was settled, e.g. "₱500.00 · 8 hrs community service".
// Every settlement is both payment and community service now; records settled
// before that may carry another method, and hours or area may be empty, so
// nothing here may assume a value is present.
export function settlementSummary(s) {
  if (!s || s.status !== "settled") return "";
  const parts = [];
  if (s.amount != null) parts.push(`${peso(s.amount)} paid`);
  if (s.hours != null) parts.push(`${s.hours} hr${Number(s.hours) === 1 ? "" : "s"} community service`);
  else if (s.method === "both" || s.method === "community") parts.push("community service done");
  if (!parts.length && s.method_label) parts.push(s.method_label);
  return parts.join(" · ");
}

export function fileSize(bytes) {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
