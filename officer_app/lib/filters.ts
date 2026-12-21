import type { Assignment } from "@/context/AssignmentContext";

/**
 * The filter vocabulary an officer sees, mapped onto the violation codes the
 * system actually has. "Weapon" is the `theft` code (Dangerous Weapon
 * Observed) and "Waste" is `disposal`. Anything unmapped only shows under All.
 */
export const CATEGORIES = ["All", "Drinking", "Smoking", "Parking", "Weapon", "Waste"] as const;
export type Category = (typeof CATEGORIES)[number];

export const DATE_FILTERS = ["Any time", "Today", "Last 7 days", "Last 30 days"] as const;
export type DateFilter = (typeof DATE_FILTERS)[number];

const CODE_TO_CATEGORY: Record<string, Category> = {
  drinking: "Drinking",
  smoking: "Smoking",
  parking: "Parking",
  theft: "Weapon",
  disposal: "Waste",
};

export const categoryOf = (a: Assignment): Category | null =>
  CODE_TO_CATEGORY[a.violationType.code] ?? null;

export function matchesDate(a: Assignment, f: DateFilter): boolean {
  if (f === "Any time") return true;
  const days = (Date.now() - new Date(a.dispatchedAt).getTime()) / 86_400_000;
  if (f === "Today") return days < 1;
  if (f === "Last 7 days") return days <= 7;
  return days <= 30;
}

export function applyFilters(
  list: Assignment[],
  category: Category,
  date: DateFilter,
  query: string,
): Assignment[] {
  const q = query.trim().toLowerCase();
  return list.filter((a) => {
    if (category !== "All" && categoryOf(a) !== category) return false;
    if (!matchesDate(a, date)) return false;
    if (!q) return true;
    return (
      a.violationType.label.toLowerCase().includes(q) ||
      a.location.toLowerCase().includes(q) ||
      a.code.toLowerCase().includes(q) ||
      (a.description ?? "").toLowerCase().includes(q)
    );
  });
}

export const countFor = (list: Assignment[], category: Category, date: DateFilter) =>
  applyFilters(list, category, date, "").length;
