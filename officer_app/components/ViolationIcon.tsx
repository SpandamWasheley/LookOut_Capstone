import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";

import { getViolationIconName } from "@/constants/violationIcons";

// Feather has no car glyph, so "car" is drawn from MaterialCommunityIcons;
// every other key keeps going through the Feather map.
export function ViolationIcon({ icon, size, color }: { icon: string; size: number; color: string }) {
  if (icon === "car") return <MaterialCommunityIcons name="car" size={size} color={color} />;
  return <Feather name={getViolationIconName(icon)} size={size} color={color} />;
}
