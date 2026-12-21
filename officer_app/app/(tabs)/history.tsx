import { Feather } from "@expo/vector-icons";
import React, { useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import AssignmentCard from "@/components/AssignmentCard";
import { AutoScrollView } from "@/components/AutoScrollView";
import { FilterButton } from "@/components/FilterButton";
import { FilterSheet } from "@/components/FilterSheet";
import { AssignmentCardSkeleton } from "@/components/ui/Skeleton";
import { GUTTER, radius, space, TAB_CLEARANCE, type as T } from "@/constants/theme";
import { useAssignments } from "@/context/AssignmentContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { applyFilters, type Category, type DateFilter } from "@/lib/filters";
import { animateLayout, Reveal } from "@/lib/motion";

type Filter = "all" | "resolved" | "dismissed";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "resolved", label: "Resolved" },
  { key: "dismissed", label: "Dismissed" },
];

/**
 * Closed violations, read-only. There is deliberately no "Reopen" here: putting
 * a closed alert back in play is an admin action on the dashboard, not
 * something an officer does from their phone.
 */
export default function HistoryScreen() {
  const { historyAssignments, loading, error } = useAssignments();
  const { officer } = useAuth();
  const c = useColors();
  const insets = useSafeAreaInsets();

  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category>("All");
  const [date, setDate] = useState<DateFilter>("Any time");
  const [sheet, setSheet] = useState(false);
  const myId = officer?.officerId;

  const mine = useMemo(
    () => historyAssignments.filter((a) => myId != null && a.assignedOfficerIds.includes(myId)),
    [historyAssignments, myId],
  );

  const shown = useMemo(() => {
    const byOutcome =
      filter === "all"
        ? mine
        : filter === "resolved"
          ? mine.filter((a) => a.status === "resolved")
          : mine.filter((a) => a.status === "acknowledged");
    return applyFilters(byOutcome, category, date, search).sort(
      (a, b) => new Date(b.dispatchedAt).getTime() - new Date(a.dispatchedAt).getTime(),
    );
  }, [mine, filter, category, date, search]);

  const filtering = category !== "All" || date !== "Any time";

  return (
    <View style={[styles.root, { backgroundColor: c.background }]}>
      <AutoScrollView
        contentContainerStyle={{
          paddingTop: insets.top + (Platform.OS === "web" ? space.lg : space.base),
          paddingBottom: insets.bottom + TAB_CLEARANCE + space.base,
          paddingHorizontal: GUTTER,
        }}
        overScrollMode="never"
      >
        <Text style={[T.meta, { color: c.mutedForeground }]}>Everything you have closed</Text>
        <Text style={[T.title, styles.headline, { color: c.foreground }]}>History</Text>

        <View style={styles.searchRow}>
          <View style={[styles.search, { backgroundColor: c.card, borderColor: c.border }]}>
            <Feather name="search" size={16} color={c.mutedForeground} />
            <TextInput
              value={search}
              onChangeText={(v) => {
                animateLayout();
                setSearch(v);
              }}
              placeholder="Search closed violations"
              placeholderTextColor={c.mutedForeground}
              style={[T.body, styles.searchInput, { color: c.foreground }]}
              returnKeyType="search"
            />
            {search.length > 0 && (
              <Pressable
                onPress={() => {
                  animateLayout();
                  setSearch("");
                }}
                accessibilityLabel="Clear search"
                hitSlop={10}
              >
                <Feather name="x" size={15} color={c.mutedForeground} />
              </Pressable>
            )}
          </View>
          <FilterButton onPress={() => setSheet(true)} active={filtering} label="Filter history" />
        </View>

        {/* One of three, as a pill track. */}
        <View style={[styles.segments, { backgroundColor: c.card, borderColor: c.border }]}>
          {FILTERS.map((option) => {
            const active = filter === option.key;
            return (
              <Pressable
                key={option.key}
                onPress={() => {
                  animateLayout();
                  setFilter(option.key);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.segment, { backgroundColor: active ? c.primary : "transparent" }]}
              >
                <Text style={[T.label, { color: active ? c.primaryForeground : c.mutedForeground }]}>
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {loading ? (
          <>
            <AssignmentCardSkeleton />
            <AssignmentCardSkeleton />
          </>
        ) : error ? (
          <Reveal style={styles.empty}>
            <Feather name="wifi-off" size={36} color={c.mutedForeground} />
            <Text style={[T.heading, { color: c.foreground }]}>Can&apos;t reach the server</Text>
            <Text style={[T.body, styles.emptyBody, { color: c.mutedForeground }]}>{error}</Text>
          </Reveal>
        ) : shown.length === 0 ? (
          <Reveal style={styles.empty}>
            <Feather name="clock" size={40} color={c.mutedForeground} />
            <Text style={[T.heading, { color: c.foreground }]}>
              {mine.length === 0 ? "Nothing closed yet" : "No matching closed alerts"}
            </Text>
            <Text style={[T.body, styles.emptyBody, { color: c.mutedForeground }]}>
              {mine.length === 0
                ? "Violations you resolve or dismiss are kept here."
                : "Try adjusting your category, date, or search."}
            </Text>
          </Reveal>
        ) : (
          <>
            <View style={styles.section}>
              <View style={[styles.sectionSpine, { backgroundColor: c.foreground }]} />
              <Text style={[T.heading, { color: c.foreground }]}>
                {filter === "all" ? "Closed" : FILTERS.find((f) => f.key === filter)?.label}
              </Text>
              <Text style={[T.metaStrong, styles.count, { color: c.mutedForeground }]}>{shown.length}</Text>
            </View>
            {shown.map((a, i) => (
              <AssignmentCard key={a.id} assignment={a} index={i} />
            ))}
          </>
        )}
      </AutoScrollView>

      <FilterSheet
        visible={sheet}
        items={mine}
        category={category}
        date={date}
        onClose={() => setSheet(false)}
        onApply={(cat, d) => {
          animateLayout();
          setCategory(cat);
          setDate(d);
          setSheet(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headline: { marginTop: space.xxs, marginBottom: space.base },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: space.md },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.base,
    height: 44,
  },
  searchInput: { flex: 1, padding: 0 },
  filterBtn: { width: 44, height: 44, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  filterDot: { position: "absolute", top: 7, right: 7, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  segments: { flexDirection: "row", padding: 4, borderWidth: 1, borderRadius: 999, marginBottom: space.lg },
  segment: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: space.sm + 2, borderRadius: 999 },
  section: { flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.md },
  sectionSpine: { width: 5, height: 20, borderRadius: 3 },
  count: { marginLeft: "auto" },
  empty: { alignItems: "center", justifyContent: "center", paddingVertical: 56, gap: space.md },
  emptyBody: { textAlign: "center", maxWidth: 300 },
});
