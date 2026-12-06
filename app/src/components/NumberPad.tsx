/**
 * The on-screen number pad for amounts: 1 to 9, a point, 0 and delete. No
 * system keyboard, so nothing on the screen moves while you type. Holding
 * delete clears the amount. Keeps two decimals at most (cleanAmount).
 *
 * Typing never re-renders the pad: it does not hold the value, the keys are
 * memoised, and `onKey` should be a stable callback (the screen applies
 * `press` to its own state with a functional update).
 */
import { memo } from "react";
import { View, type ViewStyle } from "react-native";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { cleanAmount } from "../lib/format";
import { haptic, PressableScale } from "../lib/motion";
import { ring, T } from "./primitives";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "del"] as const;
export type PadKey = (typeof KEYS)[number];
const MAX_DIGITS = 9;

export function press(value: string, key: PadKey | "clear"): string {
  if (key === "clear") return "";
  if (key === "del") return value.slice(0, -1);
  if (key === "." && value.includes(".")) return value;
  if (key === "." && value === "") return "0.";
  if (value === "0" && key !== ".") return key;
  if (value.replace(".", "").length >= MAX_DIGITS) return value;
  return cleanAmount(value + key);
}

const Key = memo(function Key({ k, height, onKey }: { k: PadKey; height: number; onKey: (k: PadKey | "clear") => void }) {
  return (
    <View style={{ width: "33.333%", padding: space[1] }}>
      <PressableScale
        testID={`key-${k}`}
        scaleTo={0.94}
        // the tick lands on touch down, as a keyboard's does
        onPressIn={() => haptic.selection()}
        onPress={() => onKey(k)}
        onLongPress={
          k === "del"
            ? () => {
                haptic.medium();
                onKey("clear");
              }
            : undefined
        }
        accessibilityRole="button"
        accessibilityLabel={k === "del" ? s("order.deleteKey") : k === "." ? "Point" : k}
        style={(st) => [
          {
            height,
            borderRadius: radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: st.pressed || st.hovered ? C.sand : "transparent",
          } as ViewStyle,
          ring(st.focused),
        ]}
      >
        {k === "del" ? (
          <Icon name="delete" size={26} />
        ) : (
          <T step="subtitle" figures>
            {k}
          </T>
        )}
      </PressableScale>
    </View>
  );
});

export const NumberPad = memo(function NumberPad({ onKey, keyHeight = 56 }: { onKey: (k: PadKey | "clear") => void; keyHeight?: number }) {
  return (
    <View accessibilityLabel={s("order.pad")} style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {KEYS.map((k) => (
        <Key key={k} k={k} height={keyHeight} onKey={onKey} />
      ))}
    </View>
  );
});
