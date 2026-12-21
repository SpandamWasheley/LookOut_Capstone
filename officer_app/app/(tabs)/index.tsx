import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import AssignmentCard from "@/components/AssignmentCard";
import { AutoScrollView } from "@/components/AutoScrollView";
import { FilterButton } from "@/components/FilterButton";
import { FilterSheet } from "@/components/FilterSheet";
import { Logo } from "@/components/Logo";
import { AssignmentCardSkeleton } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { GUTTER, radius, space, TAB_CLEARANCE, type as T } from "@/constants/theme";
import { useAssignments } from "@/context/AssignmentContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { applyFilters, categoryOf, type Category, type DateFilter } from "@/lib/filters";
import { animateLayout, Reveal } from "@/lib/motion";

const CHIPS: { cat: Exclude<Category, "All">; color: string }[] = [
  { cat: "Drinking", color: "#a855f7" },
  { cat: "Waste", color: "#22c55e" },
  { cat: "Smoking", color: "#6b8cae" },
  { cat: "Parking", color: "#f97316" },
  { cat: "Weapon", color: "#ef4444" },
];

export default function AssignmentsScreen() {
  const { activeAssignments, loading, error, refreshAssignments } = useAssignments();
  const { officer } = useAuth();
  const router = useRouter();
  const c = useColors();
  const insets = useSafeAreaInsets();

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category>("All");
  const [date, setDate] = useState<DateFilter>("Any time");
  const [sheet, setSheet] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const mine = useMemo(
    () =>
      activeAssignments.filter(
        (a) =>
          ["active", "dispatched"].includes(a.status) &&
          officer?.officerId != null &&
          a.assignedOfficerIds.includes(officer.officerId),
      ),
    [activeAssignments, officer],
  );

  const shown = useMemo(() => applyFilters(mine, category, date, search), [mine, category, date, search]);

  // Most recent first: what the hero card's button opens.
  const newest = useMemo(
    () =>
      [...mine].sort(
        (a, b) => new Date(b.dispatchedAt).getTime() - new Date(a.dispatchedAt).getTime(),
      )[0],
    [mine],
  );

  const filtering = category !== "All" || date !== "Any time";

  const greeting = (() => {
    const hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  })();
  const firstName = (officer?.name ?? "").trim().split(/\s+/)[0] ?? "";
  const initials = (officer?.name ?? "")
    .split(" ")
    .filter(Boolean)
    .slice(-2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  const handleRefresh = async () => {
    setRefreshing(true);
    await refreshAssignments();
    setRefreshing(false);
  };

  const dark = c.scheme === "dark";
  const openCount = mine.length;

  return (
    <View style={[styles.root, { backgroundColor: c.background }]}>
      <AutoScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={c.foreground}
            colors={[c.foreground]}
            progressBackgroundColor={c.card}
          />
        }
        contentContainerStyle={{
          paddingTop: insets.top + (Platform.OS === "web" ? space.lg : space.base),
          paddingBottom: insets.bottom + TAB_CLEARANCE + space.base,
          paddingHorizontal: GUTTER,
        }}
        overScrollMode="never"
      >
        {/* Header: mark, greeting, avatar. */}
        <View style={styles.identity}>
          <Logo size={42} />
          <View style={styles.identityText}>
            <Text style={[T.meta, { color: c.mutedForeground }]}>{greeting},</Text>
            <Text style={[T.title, { color: c.foreground, fontSize: 21, lineHeight: 26 }]} numberOfLines={1}>
              Officer {firstName}
            </Text>
          </View>
          <Pressable
            onPress={() => router.navigate("/(tabs)/profile")}
            accessibilityLabel="Open profile"
            style={[styles.avatar, { backgroundColor: dark ? "#194756" : c.primary, borderColor: dark ? "#ffffff" : "#F0D5BC" }]}
          >
            <Text style={[T.label, { color: "#ffffff" }]}>{initials || "O"}</Text>
          </Pressable>
        </View>

        {/* Search + filter. */}
        <View style={styles.searchRow}>
          <View style={[styles.search, { backgroundColor: c.card, borderColor: c.border }]}>
            <Feather name="search" size={16} color={c.mutedForeground} />
            <TextInput
              value={search}
              onChangeText={(v) => {
                animateLayout();
                setSearch(v);
              }}
              placeholder="Search your violations"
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
          <FilterButton onPress={() => setSheet(true)} active={filtering} label="Filter violations" />
        </View>

        {/* Daily overview. */}
        <Reveal>
          <View style={[styles.hero, { backgroundColor: "#0e2a33", borderColor: "rgba(130,195,214,0.18)" }]}>
            <View style={[styles.blob, dark && styles.whiteBlob, { top: -32, right: -32, width: 128, height: 128 }]} />
            <View style={[styles.blob, dark && styles.whiteBlob, { bottom: -40, right: 32, width: 96, height: 96, opacity: 0.2 }]} />
            <View style={styles.heroTop}>
              <View style={styles.heroEyebrow}>
                <View style={[styles.heroDot, dark && { backgroundColor: "#ffffff" }]} />
                <Text style={[T.metaStrong, styles.heroEyebrowText, dark && { color: "#ffffff" }]}>DAILY OVERVIEW</Text>
              </View>
              <View style={styles.heroBadge}>
                <Text style={[T.metaStrong, { color: "#ffffff" }]}>{openCount} open</Text>
              </View>
            </View>
            <Text style={[T.title, { color: "#ffffff", fontSize: 20, lineHeight: 26 }]}>
              {openCount > 0
                ? `${openCount} Active ${openCount === 1 ? "Alert" : "Alerts"} Assigned`
                : "All Alerts Cleared"}
            </Text>
            <Text style={[T.meta, styles.heroSub]}>
              {openCount > 0
                ? "Review footage and resolve or dismiss each alert"
                : "Great work. Your closed alerts are in History."}
            </Text>
            {newest && (
              <Pressable
                onPress={() => router.push(`/assignment/${newest.id}`)}
                style={({ pressed }) => [styles.heroBtn, dark && { backgroundColor: "#ffffff" }, { opacity: pressed ? 0.85 : 1 }]}
              >
                <Text style={[T.label, { color: "#0e2a33" }]}>Inspect Recent Alert</Text>
                <Feather name="arrow-right" size={14} color="#0e2a33" />
              </Pressable>
            )}
          </View>
        </Reveal>

        {/* One chip per violation type, counting what is assigned to this
            officer. Tapping one filters the list; tapping it again clears. */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={styles.chipsScroll}>
          {CHIPS.map(({ cat, color }) => {
            const n = mine.filter((a) => categoryOf(a) === cat).length;
            const on = category === cat;
            return (
              <Pressable
                key={cat}
                onPress={() => {
                  animateLayout();
                  setCategory(on ? "All" : cat);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: on ? c.primary : c.card,
                    borderColor: on ? c.primary : c.border,
                  },
                ]}
              >
                <View style={[styles.chipDot, { backgroundColor: color }]} />
                <Text style={[T.label, { color: on ? c.primaryForeground : c.foreground }]}>{cat}</Text>
                <View style={[styles.chipCount, { backgroundColor: on ? "rgba(255,255,255,0.2)" : c.secondary }]}>
                  <Text style={[T.metaStrong, { color: on ? c.primaryForeground : c.mutedForeground }]}>{n}</Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>

        {loading ? (
          <>
            <SectionHeading label="Assigned to you" />
            <AssignmentCardSkeleton />
            <AssignmentCardSkeleton />
          </>
        ) : error ? (
          <Reveal style={styles.empty}>
            <Feather name="wifi-off" size={36} color={c.mutedForeground} />
            <Text style={[T.heading, { color: c.foreground }]}>Can&apos;t reach the server</Text>
            <Text style={[T.body, styles.emptyBody, { color: c.mutedForeground }]}>{error}</Text>
            <Button label="Try again" onPress={refreshAssignments} variant="quiet" full={false} />
          </Reveal>
        ) : shown.length === 0 ? (
          <Reveal style={styles.empty}>
            <Feather name={mine.length === 0 ? "check-circle" : "search"} size={40} color={c.mutedForeground} />
            <Text style={[T.heading, { color: c.foreground }]}>
              {mine.length === 0 ? "Nothing assigned to you" : "No match"}
            </Text>
            <Text style={[T.body, styles.emptyBody, { color: c.mutedForeground }]}>
              {mine.length === 0
                ? "New violations appear here as dispatch assigns them to you."
                : "Nothing matches this search or filter."}
            </Text>
            {mine.length > 0 && (filtering || search !== "") && (
              <Button
                label="Clear filter"
                variant="quiet"
                full={false}
                onPress={() => {
                  animateLayout();
                  setCategory("All");
                  setDate("Any time");
                  setSearch("");
                }}
              />
            )}
          </Reveal>
        ) : (
          <>
            <SectionHeading label="Assigned to you" count={shown.length} />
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

function SectionHeading({ label, count }: { label: string; count?: number }) {
  const c = useColors();
  return (
    <View style={styles.section}>
      <View style={[styles.sectionSpine, { backgroundColor: c.foreground }]} />
      <Text style={[T.heading, { color: c.foreground }]}>{label}</Text>
      {count !== undefined && (
        <View style={[styles.sectionPill, { backgroundColor: c.card, borderColor: c.border }]}>
          <View style={[styles.sectionDot, { backgroundColor: c.closed }]} />
          <Text style={[T.metaStrong, { color: c.foreground }]}>{count} active</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  identity: { flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.base },
  identityText: { flex: 1, minWidth: 0 },
  avatar: { width: 40, height: 40, borderRadius: 20, borderWidth: 2, alignItems: "center", justifyContent: "center" },

  searchRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: space.base },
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

  hero: { borderRadius: 24, borderWidth: 1, padding: space.lg, overflow: "hidden", marginBottom: space.md },
  blob: { position: "absolute", borderRadius: 999, backgroundColor: "#F0D5BC", opacity: 0.2 },
  heroTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space.sm },
  heroEyebrow: { flexDirection: "row", alignItems: "center", gap: 6 },
  whiteBlob: { backgroundColor: "#ffffff", opacity: 0.1 },
  heroDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#F0D5BC" },
  heroEyebrowText: { color: "#F0D5BC", letterSpacing: 1 },
  heroBadge: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.15)" },
  heroSub: { color: "rgba(255,255,255,0.75)", marginTop: 4, marginBottom: space.base },
  heroBtn: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#F0D5BC",
    paddingHorizontal: space.base,
    paddingVertical: space.sm + 2,
    borderRadius: 999,
  },

  chipsScroll: { flexGrow: 0, marginHorizontal: -GUTTER },
  chips: { gap: space.sm, paddingVertical: space.xs, paddingHorizontal: GUTTER, marginBottom: space.base },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: 16,
    borderWidth: 1,
  },
  chipDot: { width: 8, height: 8, borderRadius: 4 },
  chipCount: { minWidth: 20, paddingHorizontal: 6, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },

  section: { flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.md, marginTop: space.xs },
  sectionSpine: { width: 5, height: 20, borderRadius: 3 },
  sectionPill: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  sectionDot: { width: 6, height: 6, borderRadius: 3 },
  empty: { alignItems: "center", justifyContent: "center", paddingVertical: 56, gap: space.md },
  emptyBody: { textAlign: "center", maxWidth: 300 },
});
