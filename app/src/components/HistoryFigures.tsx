/**
 * Small pieces for history read back to the trader ("How you trade", the
 * weekly reflection): a two-column grid of figure tiles, and a small line of
 * the cumulative result by day. No axis, no scrubbing: the figures beside it
 * say the numbers.
 */
import { useState } from "react";
import { View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { curveGeometry } from "../api/fingerprint";
import { color as C, radius, space } from "../theme/tokens";
import { HiddenValue } from "./controls";
import { T } from "./primitives";
import { Surface } from "./surface";

export type Tile = { key: string; label: string; value: string | null; tone?: string };

/** Figures as small tiles, two to a row. A null value is hidden by the trader: the calm dots. */
export function TileGrid({ tiles, testID }: { tiles: Tile[]; testID?: string }) {
  if (tiles.length === 0) return null;
  return (
    <View testID={testID} style={{ flexDirection: "row", flexWrap: "wrap", gap: space[3] }}>
      {tiles.map((x) => (
        <Surface
          key={x.key}
          level="raised"
          style={{ flexGrow: 1, flexBasis: "40%", minHeight: 76, paddingHorizontal: space[4], paddingVertical: space[3], gap: space[1], borderRadius: radius.cardSm }}
        >
          <View accessible={x.value !== null} accessibilityLabel={x.value !== null ? `${x.label}: ${x.value}` : undefined} style={{ gap: space[1] }}>
            <T step="label" weight="regular" tone={C.inkSoft}>
              {x.label}
            </T>
            {x.value === null ? (
              <HiddenValue step="small" compact />
            ) : (
              <T step="body" weight="medium" tone={x.tone ?? C.ink} figures>
                {x.value}
              </T>
            )}
          </View>
        </Surface>
      ))}
    </View>
  );
}

/** The cumulative result as one small line over a quiet zero line; teal when it ends at or above zero, terracotta below. */
export function Curve({ values, label, height = 64 }: { values: number[]; label: string; height?: number }) {
  const [w, setW] = useState(0);
  const g = curveGeometry(values, w, height, 6);
  const tone = values.length && values[values.length - 1] < 0 ? C.trough : C.crest;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ height }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {g && (
        <Svg width={w} height={height}>
          <Line x1={0} x2={w} y1={g.zeroY} y2={g.zeroY} stroke={C.stone} strokeWidth={1} strokeDasharray="3 4" />
          <Path d={g.path} stroke={tone} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          <Circle cx={Math.min(w - 3, g.last.x)} cy={g.last.y} r={3} fill={tone} />
        </Svg>
      )}
    </View>
  );
}
