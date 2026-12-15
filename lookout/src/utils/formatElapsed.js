// "7 min" / "2 hrs" / "3 Days" — whole units, rounded down.
export function formatElapsed(fromDate, now = Date.now()) {
  const mins = Math.max(0, Math.floor((now - new Date(fromDate).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
  const days = Math.floor(hrs / 24);
  return `${days} ${days === 1 ? "Day" : "Days"}`;
}
