import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { Logo } from "@/components/Logo";
import { Spinner } from "@/components/ui/Spinner";
import { space, type as T } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

/**
 * What an officer sees while the app works out whether they are signed in.
 *
 * NavigationGuard (in _layout.tsx) redirects away from here as soon as it
 * knows, so this is on screen for a moment — but it is the FIRST moment, and
 * it used to be a bare grey spinner centred on an empty background, which is
 * indistinguishable from an app that has failed to start.
 *
 * Same mark as the launcher icon and the sign-in screen, so the handover from
 * the splash is seamless: the mark is already on screen when the splash lifts.
 */
export default function IndexScreen() {
  const c = useColors();

  return (
    <View style={[styles.root, { backgroundColor: c.background }]}>
      <View style={styles.brand}>
        <Logo size={72} />
        <Text style={[T.title, { color: c.foreground }]}>LookOut</Text>
      </View>
      <Spinner size={22} label="Opening LookOut" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.xxxl },
  brand: { alignItems: "center", gap: space.sm },
});
