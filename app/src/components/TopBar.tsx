/**
 * Top bar: lockup, Mock badge, balance and the menu button. The menu opens a
 * sheet under the bar with the nav at subtitle size (the design's phone layout).
 */
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Icon } from "../brand/Icon";
import { Lockup } from "../brand/Logo";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { money } from "../lib/format";
import { Badge, IconButton, ring, T } from "./primitives";

export type NavTarget = "trade" | "waves" | "positions" | "history";

export function TopBar({ balance, onNav }: { balance: number | null; onNav?: (to: NavTarget) => void }) {
  const [open, setOpen] = useState(false);
  const items: { id: NavTarget; label: string }[] = [
    { id: "trade", label: s("nav.trade") },
    { id: "waves", label: s("nav.waves") },
    { id: "positions", label: s("nav.positions") },
    { id: "history", label: s("nav.history") },
  ];
  return (
    <View style={{ zIndex: 40 }}>
      <View
        accessibilityRole="header"
        style={{
          height: 64,
          paddingHorizontal: space[4],
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          borderBottomWidth: 1,
          borderBottomColor: C.ink,
          backgroundColor: C.paper,
        }}
      >
        <View accessible accessibilityRole="image" accessibilityLabel="sine">
          <Lockup height={26} />
        </View>
        <View style={{ flex: 1 }} />
        <Badge label={s("nav.mockBadge")} />
        {balance !== null && (
          <View
            accessible
            accessibilityLabel={`${s("extra.balance")}: ${money(balance)}`}
            style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}
          >
            <Icon name="wallet" size={20} />
            <T step="small" weight="medium" figures>
              {money(balance)}
            </T>
          </View>
        )}
        <IconButton
          icon={open ? "close" : "menu"}
          label={open ? "Close menu" : "Open menu"}
          expanded={open}
          onPress={() => setOpen((o) => !o)}
        />
      </View>
      {open && (
        <View
          style={{
            position: "absolute",
            top: 64,
            left: 0,
            right: 0,
            paddingTop: space[5],
            paddingHorizontal: space[4],
            paddingBottom: space[6],
            gap: space[3],
            backgroundColor: C.paper,
            borderBottomWidth: 1,
            borderBottomColor: C.ink,
          }}
          accessibilityLabel="Main"
        >
          {items.map((x) => (
            <Pressable
              key={x.id}
              accessibilityRole="link"
              onPress={() => {
                setOpen(false);
                onNav?.(x.id);
              }}
              style={(st) => [{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }, ring((st as { focused?: boolean }).focused)]}
            >
              {(st) => (
                <T step="subtitle" tone={(st as { hovered?: boolean }).hovered || x.id === "trade" ? C.ink : C.inkSoft}>
                  {x.label}
                </T>
              )}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
