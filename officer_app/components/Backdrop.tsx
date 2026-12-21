import React from "react";
import { StyleSheet, View } from "react-native";

import { useColors } from "@/hooks/useColors";

/**
 * The two soft circles behind the sign-in screens: a large one bleeding off
 * the top-right corner and a smaller one off the left edge. Sand in light
 * mode, white in dark (beige is a light-mode colour only).
 */
export function Backdrop() {
  const c = useColors();
  const dark = c.scheme === "dark";
  const fill = dark ? "rgba(255,255,255,0.07)" : "rgba(240,213,188,0.45)";
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.big, { backgroundColor: fill }]} />
      <View style={[styles.small, { backgroundColor: fill, opacity: dark ? 0.8 : 0.7 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  big: { position: "absolute", top: -90, right: -90, width: 260, height: 260, borderRadius: 130 },
  small: { position: "absolute", top: 150, left: -60, width: 130, height: 130, borderRadius: 65 },
});
