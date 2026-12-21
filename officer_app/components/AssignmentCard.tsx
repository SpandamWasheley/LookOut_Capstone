import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { radius, space, type as T } from "@/constants/theme";
import { ViolationIcon } from "@/components/ViolationIcon";
import { Assignment } from "@/context/AssignmentContext";
import { useColors } from "@/hooks/useColors";
import { readable, wash } from "@/lib/tint";
import { Reveal, stagger, usePressScale } from "@/lib/motion";

/**
 * Whole words, not "3m ago".
 *
 * The abbreviation saved nothing on a line with this much room, and an officer
 * scanning a list under time pressure should not have to expand "21m" into a
 * duration. Minutes matter here — a vehicle parked 6 minutes ago and one
 * parked 40 minutes ago are different situations — so the unit is never
 * dropped.
 */
function timeAgo(isoString: string): string {
  const seconds = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
  if (seconds < 45) return "just now";
  const plural = (n: number, unit: string) => n + " " + unit + (n === 1 ? "" : "s") + " ago";
  if (seconds < 3600) return plural(Math.floor(seconds / 60), "minute");
  if (seconds < 86400) return plural(Math.floor(seconds / 3600), "hour");
  return plural(Math.floor(seconds / 86400), "day");
}

interface Props {
  assignment: Assignment;
  /** Position in the list: staggers the entrance. Omit for no entrance. */
  index?: number;
}

export default function AssignmentCard({ assignment, index }: Props) {
  const router = useRouter();
  const c = useColors();
  const press$ = usePressScale(0.985);

  /**
   * Status in the officer's language, not the database's.
   *
   * "Pending" described the record, not the officer. What an officer needs to
   * know is whether this one is waiting on THEM, so `active` says so and
   * `dispatched` reads "Assigned" -- it is on their plate, out of the queue.
   *
   * Dismissed is deliberately not red. It means the alert was judged a false
   * alarm, and colouring a false alarm like a live violation is the one
   * reading here that would be actively misleading.
   */
  const status = {
    active: { label: "Needs you", color: c.urgent },
    dispatched: { label: "Assigned", color: c.closed },
    resolved: { label: "Resolved", color: c.closed },
    acknowledged: { label: "Dismissed", color: c.mutedForeground },
  }[assignment.status];

  const level =
    assignment.levelLabel === "Likely"
      ? c.urgent
      : assignment.levelLabel === "Possible"
        ? c.pending
        : c.mutedForeground;

  const typeColor = assignment.violationType.color;
  const statusWash =
    assignment.status === "active"
      ? c.urgentSoft
      : assignment.status === "acknowledged"
        ? c.secondary
        : c.closedSoft;
  const levelWash =
    assignment.levelLabel === "Likely"
      ? c.urgentSoft
      : assignment.levelLabel === "Possible"
        ? c.pendingSoft
        : c.secondary;

  const card = (
    <Animated.View style={press$.style}>
    <Pressable
      {...press$.handlers}
      onPress={() => {
        if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push(`/assignment/${assignment.id}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${assignment.violationType.label} at ${assignment.location}. ${status.label}.`}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: c.card,
          borderColor: c.border,
          borderRadius: radius.card,
          opacity: pressed ? 0.85 : 1,
        },
        c.lift(1),
      ]}
    >
      {/* The spine: coloured by violation type, floating just inside the
          card's left edge, so the list scans by colour first. */}
      <View style={[styles.spine, { backgroundColor: typeColor }]} />

      <View style={styles.body}>
        <View style={styles.top}>
          <View style={[styles.icon, { backgroundColor: wash(typeColor, c.scheme) }]}>
            <ViolationIcon
              code={assignment.violationType.code}
              icon={assignment.violationType.icon}
              size={19}
              color={readable(typeColor, c.scheme)}
            />
          </View>
          <View style={styles.name}>
            <Text style={[T.heading, { color: c.foreground }]} numberOfLines={1}>
              {assignment.violationType.label}
            </Text>
            <View style={styles.where}>
              <Feather name="map-pin" size={12} color={c.mutedForeground} />
              <Text style={[T.meta, styles.whereText, { color: c.mutedForeground }]} numberOfLines={1}>
                {assignment.location}
              </Text>
              <Text style={[T.meta, { color: c.mutedForeground }]}>·</Text>
              <Text style={[T.meta, { color: c.mutedForeground }]} numberOfLines={1}>
                {timeAgo(assignment.dispatchedAt)}
              </Text>
            </View>
          </View>
        </View>

        <View style={[styles.foot, { borderTopColor: c.border }]}>
          <Text style={[T.code, { color: c.foreground }]}>{assignment.code}</Text>
          <View style={[styles.status, { backgroundColor: statusWash }]}>
            <View style={[styles.dot, { backgroundColor: status.color }]} />
            <Text style={[T.metaStrong, { color: status.color }]}>{status.label}</Text>
          </View>
        </View>
      </View>
    </Pressable>
    </Animated.View>
  );

  // Only a card that arrives rises into place; the poll keeps existing ones.
  return index === undefined ? card : <Reveal delay={stagger(index)}>{card}</Reveal>;
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", borderWidth: 1, marginBottom: space.md, overflow: "hidden" },
  spine: { position: "absolute", left: 0, top: 12, bottom: 12, width: 5, borderTopRightRadius: 3, borderBottomRightRadius: 3 },
  body: { flex: 1, padding: space.base, paddingLeft: space.lg, minWidth: 0 },
  top: { flexDirection: "row", alignItems: "center", gap: space.md },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  name: { flex: 1, minWidth: 0, gap: space.xxs },
  status: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.pill },
  dot: { width: 6, height: 6, borderRadius: radius.pill },
  where: { flexDirection: "row", alignItems: "center", gap: space.xs },
  whereText: { flexShrink: 1 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: space.md,
    paddingTop: space.sm + 2,
    borderTopWidth: 1,
  },
  levelPill: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.pill },
});
