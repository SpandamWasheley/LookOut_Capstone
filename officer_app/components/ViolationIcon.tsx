import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";

import { getViolationIconName } from "@/constants/violationIcons";

type Glyph = { set: "mci"; name: React.ComponentProps<typeof MaterialCommunityIcons>["name"] } | { set: "feather"; name: keyof typeof Feather.glyphMap };

/**
 * One glyph per violation, matching the web dashboard (lucide): Cigarette,
 * Beer, Car, ShieldAlert, Trash2. Keyed by violation CODE, because the
 * backend's own icon key is too coarse to tell smoking from drinking.
 */
const BY_CODE: Record<string, Glyph> = {
  smoking: { set: "mci", name: "smoking" },
  drinking: { set: "mci", name: "beer" },
  parking: { set: "mci", name: "car" },
  theft: { set: "mci", name: "shield-alert-outline" },
  disposal: { set: "feather", name: "trash-2" },
};

/** The same glyphs by the filter's category names. */
export const CATEGORY_CODE: Record<string, string> = {
  Drinking: "drinking",
  Smoking: "smoking",
  Parking: "parking",
  Weapon: "theft",
  Waste: "disposal",
};

export function ViolationIcon({
  icon,
  code,
  size,
  color,
}: {
  icon?: string;
  code?: string;
  size: number;
  color: string;
}) {
  const g = code ? BY_CODE[code] : undefined;
  if (g?.set === "mci") return <MaterialCommunityIcons name={g.name} size={size} color={color} />;
  if (g?.set === "feather") return <Feather name={g.name} size={size} color={color} />;
  // Feather has no car glyph, so "car" is drawn from MaterialCommunityIcons;
  // every other key keeps going through the Feather map.
  if (icon === "car") return <MaterialCommunityIcons name="car" size={size} color={color} />;
  return <Feather name={getViolationIconName(icon ?? "")} size={size} color={color} />;
}
