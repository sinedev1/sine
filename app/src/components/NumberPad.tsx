/**
 * The on-screen number pad for amounts: 1 to 9, a point, 0 and delete. No
 * system keyboard, so nothing on the screen moves while you type. Holding
 * delete clears the amount. Keeps two decimals at most (cleanAmount).
 */
import { Pressable, View, type ViewStyle } from "react-native";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { cleanAmount } from "../lib/format";
import { ring, T } from "./primitives";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "del"] as const;
const MAX_DIGITS = 9;

export function press(value: string, key: (typeof KEYS)[number]): string {
  if (key === "del") return value.slice(0, -1);
  if (key === "." && value.includes(".")) return value;
  if (key === "." && value === "") return "0.";
  if (value === "0" && key !== ".") return key;
  if (value.replace(".", "").length >= MAX_DIGITS) return value;
  return cleanAmount(value + key);
}

export function NumberPad({ value, onChange, keyHeight = 56 }: { value: string; onChange: (v: string) => void; keyHeight?: number }) {
  return (
    <View accessibilityLabel={s("order.pad")} style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {KEYS.map((k) => (
        <View key={k} style={{ width: "33.333%", padding: space[1] }}>
          <Pressable
            testID={`key-${k}`}
            onPress={() => onChange(press(value, k))}
            onLongPress={k === "del" ? () => onChange("") : undefined}
            accessibilityRole="button"
            accessibilityLabel={k === "del" ? s("order.deleteKey") : k === "." ? "Point" : k}
            style={(st) => [
              {
                height: keyHeight,
                borderRadius: radius.md,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: st.pressed || (st as { hovered?: boolean }).hovered ? C.sand : "transparent",
              } as ViewStyle,
              ring((st as { focused?: boolean }).focused),
            ]}
          >
            {k === "del" ? (
              <Icon name="delete" size={26} />
            ) : (
              <T step="subtitle" figures>
                {k}
              </T>
            )}
          </Pressable>
        </View>
      ))}
    </View>
  );
}
