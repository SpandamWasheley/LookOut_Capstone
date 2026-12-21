import { Feather } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from "react";
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CATEGORY_CODE, ViolationIcon } from "@/components/ViolationIcon";
import { radius, space, type as T } from "@/constants/theme";
import type { Assignment } from "@/context/AssignmentContext";
import { useColors } from "@/hooks/useColors";
import {
  CATEGORIES,
  DATE_FILTERS,
  countFor,
  type Category,
  type DateFilter,
} from "@/lib/filters";
import { MOTION, motionReduced, settle } from "@/lib/motion";

interface Props {
  visible: boolean;
  items: Assignment[];
  category: Category;
  date: DateFilter;
  onApply: (category: Category, date: DateFilter) => void;
  onClose: () => void;
}

/**
 * The filter, as a bottom sheet. It is a sheet because it is a quick question
 * about the list behind it. An alert is NOT one: opening a violation is a full
 * page, because that is the thing an officer acts on.
 */
export function FilterSheet({ visible, items, category, date, onApply, onClose }: Props) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const enter = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  const [pc, setPc] = useState<Category>(category);
  const [pd, setPd] = useState<DateFilter>(date);

  useEffect(() => {
    if (visible) {
      setPc(category);
      setPd(date);
      setMounted(true);
      enter.setValue(0);
      Animated.timing(enter, {
        toValue: 1,
        duration: motionReduced() ? 0 : MOTION.enter,
        easing: settle,
        useNativeDriver: true,
      }).start();
    } else if (mounted) {
      Animated.timing(enter, {
        toValue: 0,
        duration: motionReduced() ? 0 : MOTION.exit,
        easing: settle,
        useNativeDriver: true,
      }).start(({ finished }) => finished && setMounted(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const results = countFor(items, pc, pd);

  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(14,42,51,0.5)", opacity: enter }]}
      />
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close filter" />
      <Animated.View
        style={[
          styles.sheet,
          {
            backgroundColor: c.background,
            borderColor: c.border,
            paddingBottom: insets.bottom + space.base,
            transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [520, 0] }) }],
          },
        ]}
      >
        <View style={styles.handleWrap}>
          <View style={[styles.handle, { backgroundColor: c.border }]} />
        </View>
        <View style={[styles.head, { borderBottomColor: c.border }]}>
          <View style={{ flex: 1 }}>
            <Text style={[T.heading, { color: c.foreground, fontSize: 18 }]}>Filter Violations</Text>
            <Text style={[T.meta, { color: c.mutedForeground }]}>
              Choose a category to filter your alerts
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityLabel="Close"
            style={[styles.close, { backgroundColor: c.card, borderColor: c.border }]}
          >
            <Feather name="x" size={16} color={c.foreground} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <Text style={[T.metaStrong, styles.eyebrow, { color: c.mutedForeground }]}>TYPE</Text>
          <View style={styles.grid}>
            {CATEGORIES.map((cat) => {
              const on = cat === pc;
              const n = countFor(items, cat, pd);
              const fg = on ? c.primaryForeground : c.foreground;
              return (
                <Pressable
                  key={cat}
                  onPress={() => setPc(on && cat !== "All" ? "All" : cat)}
                  style={[
                    styles.catCard,
                    {
                      backgroundColor: on ? c.primary : c.card,
                      borderColor: on ? c.primary : c.border,
                    },
                  ]}
                >
                  <View style={styles.catTop}>
                    <View
                      style={[
                        styles.catIcon,
                        { backgroundColor: on ? "rgba(255,255,255,0.15)" : c.secondary },
                      ]}
                    >
                      {cat === "All" ? (
                        <Feather name="grid" size={18} color={fg} />
                      ) : (
                        <ViolationIcon code={CATEGORY_CODE[cat]} size={18} color={fg} />
                      )}
                    </View>
                    <View
                      style={[styles.count, { backgroundColor: on ? "rgba(255,255,255,0.2)" : c.secondary }]}
                    >
                      <Text style={[T.metaStrong, { color: on ? c.primaryForeground : c.mutedForeground }]}>
                        {n}
                      </Text>
                    </View>
                  </View>
                  <Text style={[T.heading, { color: fg }]}>{cat}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[T.metaStrong, styles.eyebrow, { color: c.mutedForeground }]}>DATE RANGE</Text>
          <View style={styles.dates}>
            {DATE_FILTERS.map((d) => {
              const on = d === pd;
              return (
                <Pressable
                  key={d}
                  onPress={() => setPd(d)}
                  style={[
                    styles.date,
                    { backgroundColor: on ? c.primary : c.card, borderColor: on ? c.primary : c.border },
                  ]}
                >
                  <Text style={[T.label, { color: on ? c.primaryForeground : c.foreground }]}>{d}</Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        <View style={[styles.actions, { borderTopColor: c.border }]}>
          <Pressable
            onPress={() => {
              setPc("All");
              setPd("Any time");
            }}
            style={[styles.btn, { flex: 1, backgroundColor: c.card, borderColor: c.border }]}
          >
            <Text style={[T.label, { color: c.foreground }]}>Reset</Text>
          </Pressable>
          <Pressable
            onPress={() => onApply(pc, pd)}
            style={[styles.btn, { flex: 1.6, backgroundColor: c.primary, borderColor: c.primary }]}
          >
            <Text style={[T.label, { color: c.primaryForeground }]}>
              Show {results} {results === 1 ? "Result" : "Results"}
            </Text>
          </Pressable>
        </View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFillObject },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: "82%",
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: 1,
  },
  handleWrap: { alignItems: "center", paddingTop: space.md, paddingBottom: space.xs },
  handle: { width: 40, height: 5, borderRadius: 3 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
  },
  close: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  body: { paddingHorizontal: space.lg, paddingVertical: space.base },
  eyebrow: { letterSpacing: 1, marginBottom: space.sm, marginTop: space.xs },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.md, marginBottom: space.lg },
  catCard: { width: "47.5%", borderWidth: 1, borderRadius: 20, padding: space.base, gap: space.md },
  catTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  catIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  count: { minWidth: 24, height: 24, paddingHorizontal: 8, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  dates: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  date: { width: "48.5%", borderWidth: 1, borderRadius: 16, paddingVertical: space.md, alignItems: "center" },
  actions: { flexDirection: "row", gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.md, borderTopWidth: 1 },
  btn: { borderWidth: 1, borderRadius: radius.pill, paddingVertical: space.md + 1, alignItems: "center" },
});
