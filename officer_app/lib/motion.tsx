import React, { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, StyleProp, UIManager, ViewStyle } from "react-native";

/**
 * Motion, in one place.
 *
 * Everything here is React Native's own `Animated`, on the native driver —
 * deliberately NOT Reanimated or any other library: this app ships to officers
 * as an EAS Update over an existing binary, and a native module would not
 * exist on a phone until it had a whole new build. Only opacity and transform
 * are ever animated, which is what the native driver can do off the JS thread.
 *
 * One curve for everything: fast off the mark, long soft landing. It is the
 * same curve the dashboard uses, so the two apps feel like one product.
 */
export const settle = Easing.bezier(0.16, 1, 0.3, 1);
export const MOTION = { enter: 380, exit: 260, press: 140 } as const;

// Read once and kept current. Anyone who asked the phone for less motion gets
// none: every helper below checks this and shows the end state immediately.
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { reduceMotion = v; }).catch(() => {});
AccessibilityInfo.addEventListener?.("reduceMotionChanged", (v) => { reduceMotion = v; });
export const motionReduced = () => reduceMotion;

/**
 * Fades and lifts its children into place when they first appear.
 *
 * Plays on MOUNT only. A card that is already on screen is never replayed by
 * the 4-second poll, because a keyed list keeps the same instance; only a card
 * that genuinely arrives animates. `delay` staggers a list (capped by callers
 * with `stagger`, so a long list never spends seconds arriving).
 */
export function Reveal({
  children,
  delay = 0,
  distance = 14,
  style,
}: {
  children: React.ReactNode;
  delay?: number;
  distance?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reduceMotion) return;
    Animated.timing(t, {
      toValue: 1,
      duration: MOTION.enter,
      delay,
      easing: settle,
      useNativeDriver: true,
    }).start();
  }, [t, delay]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: t,
          transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** Delay for the nth item of a list: 45ms apart, none later than the 7th. */
export const stagger = (index: number) => Math.min(index, 6) * 45;

/**
 * A press that gives under the finger: the thing shrinks a few percent while
 * held and springs back. Spread `handlers` onto the Pressable and put `style`
 * on an Animated.View (or the Pressable's own Animated wrapper).
 */
export function usePressScale(to = 0.97) {
  const scale = useRef(new Animated.Value(1)).current;
  const go = (value: number, speed: number) => {
    if (reduceMotion) return;
    Animated.spring(scale, { toValue: value, speed, bounciness: 0, useNativeDriver: true }).start();
  };
  return {
    style: { transform: [{ scale }] },
    handlers: {
      onPressIn: () => go(to, 40),
      onPressOut: () => go(1, 22),
    },
  };
}

/** A one-off pop for a value that just changed (a badge count, a new state). */
export function usePop(trigger: unknown) {
  const scale = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (reduceMotion) return;
    scale.setValue(0.7);
    Animated.spring(scale, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
  }, [trigger, scale]);
  return { transform: [{ scale }] };
}

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * Call just BEFORE a state change that adds, removes or reorders list rows, and
 * the rows that stay glide to their new places while removed ones fade, instead
 * of everything snapping. Entrances are left to `Reveal` — configuring a
 * "create" here as well would drive the same opacity twice.
 */
export function animateLayout() {
  if (reduceMotion) return;
  LayoutAnimation.configureNext({
    duration: 300,
    update: { type: LayoutAnimation.Types.easeInEaseOut },
    delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
  });
}
