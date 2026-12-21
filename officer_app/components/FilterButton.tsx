import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useRef } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, View } from "react-native";

import { useColors } from "@/hooks/useColors";
import { motionReduced, settle } from "@/lib/motion";

/**
 * The filter button. It gives under the finger, and the sliders icon turns a
 * quarter on tap, so opening the sheet reads as a response to the touch
 * rather than a jump. Native driver only (transform).
 */
export function FilterButton({
  onPress,
  active,
  label,
}: {
  onPress: () => void;
  active: boolean;
  label: string;
}) {
  const c = useColors();
  const scale = useRef(new Animated.Value(1)).current;
  const turn = useRef(new Animated.Value(0)).current;

  const down = () => {
    if (motionReduced()) return;
    Animated.spring(scale, { toValue: 0.88, speed: 40, bounciness: 0, useNativeDriver: true }).start();
  };
  const up = () => {
    if (motionReduced()) return;
    Animated.spring(scale, { toValue: 1, friction: 4, tension: 180, useNativeDriver: true }).start();
  };
  const press = () => {
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (!motionReduced()) {
      turn.setValue(0);
      Animated.timing(turn, { toValue: 1, duration: 420, easing: settle, useNativeDriver: true }).start();
    }
    onPress();
  };

  return (
    <Pressable onPressIn={down} onPressOut={up} onPress={press} accessibilityLabel={label}>
      <Animated.View
        style={[
          styles.btn,
          { backgroundColor: c.card, borderColor: c.border, transform: [{ scale }] },
        ]}
      >
        <Animated.View
          style={{ transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] }) }] }}
        >
          <Feather name="sliders" size={18} color={c.foreground} />
        </Animated.View>
        {active && <View style={[styles.dot, { backgroundColor: c.urgent, borderColor: c.card }]} />}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: { width: 44, height: 44, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  dot: { position: "absolute", top: 7, right: 7, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});
