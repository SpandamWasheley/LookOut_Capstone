import React from "react";
import { Image, StyleSheet, View } from "react-native";

import { useColors } from "@/hooks/useColors";

/**
 * The LookOut mark in its rounded tile, the way the header carries it.
 * Navy tile with the sand mark in light mode, deep teal in dark, so it reads
 * as the same object on both grounds. `bare` draws just the mark.
 */
export function Logo({ size = 40, bare = false }: { size?: number; bare?: boolean }) {
  const c = useColors();
  const dark = c.scheme === "dark";
  if (bare) {
    return (
      <Image
        source={dark ? require("../assets/logo-mark-white.png") : require("../assets/logo-mark.png")}
        style={{ width: size, height: size }}
        accessibilityLabel="LookOut"
      />
    );
  }
  return (
    <View
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: size * 0.3,
          backgroundColor: dark ? "#194756" : "#0e2a33",
        },
      ]}
      accessibilityLabel="LookOut"
    >
      <Image
        source={require("../assets/logo-mark-white.png")}
        style={{ width: size * 0.62, height: size * 0.62, transform: [{ translateX: size * 0.0066 }, { translateY: -size * 0.0068 }] }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
});
