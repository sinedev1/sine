/**
 * Top bar: lockup, the Mock badge (play money) or Live badge (Phoenix), the
 * account balance from GET /portfolio and the menu button. The menu opens a
 * sheet under the bar with the nav at subtitle size (the design's phone layout).
 */
import { useState } from "react";
import { Pressable, View } from "react-native";
import { router, type Href } from "expo-router";
import { Icon } from "../brand/Icon";
import { Lockup } from "../brand/Logo";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { money } from "../lib/format";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { Badge, IconButton, ring, T } from "./primitives";

export type NavTarget = "trade" | "waves" | "positions" | "history";

type Item = { id: string; label: string; to?: NavTarget; href?: Href; action?: () => void };

export function TopBar({ onNav }: { onNav?: (to: NavTarget) => void }) {
  const [open, setOpen] = useState(false);
  const { status, kind, signOut } = useSession();
  const { portfolio, simulated } = useAccount();
  const hidden = useHidden();
  const signedIn = status === "signedIn";
  const equity = portfolio.data?.account.equity_usd ?? null;
  const balanceHidden = hidden.balances || (!!portfolio.data?.hidden && equity === null);
  const live = simulated === false;

  const inTrade = (to: NavTarget): Item["action"] => () => (onNav ? onNav(to) : router.navigate("/"));
  const items: Item[] = [
    { id: "trade", label: s("nav.trade"), action: inTrade("trade") },
    { id: "waves", label: s("nav.waves"), action: inTrade("waves") },
    { id: "positions", label: s("nav.positions"), action: inTrade("positions") },
    { id: "history", label: s("nav.history"), action: inTrade("history") },
    ...(signedIn
      ? ([
          { id: "portfolio", label: s("nav.portfolio"), href: "/portfolio" },
          { id: "agent", label: s("nav.agent"), href: "/agent" },
          { id: "recap", label: s("nav.recap"), href: "/recap" },
          { id: "settings", label: s("nav.settings"), href: "/settings" },
          ...(kind === "phantom" ? [{ id: "venue", label: s("nav.venue"), href: "/venue" as Href }] : []),
          { id: "signout", label: s("acct.signOut"), action: () => void signOut().then(() => router.replace("/welcome")) },
        ] as Item[])
      : ([{ id: "signin", label: s("acct.signIn"), href: "/welcome" }] as Item[])),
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
        <Pressable accessibilityRole="link" accessibilityLabel="sine, home" onPress={() => router.navigate("/")} hitSlop={10}>
          <Lockup height={26} />
        </Pressable>
        <View style={{ flex: 1 }} />
        {live ? <LiveBadge /> : <Badge label={s("nav.mockBadge")} />}
        {signedIn && (equity !== null || balanceHidden) && (
          <View
            accessible
            accessibilityLabel={`${live ? s("acct.liveBalance") : s("extra.balance")}: ${balanceHidden || equity === null ? s("hide.hiddenLabel") : money(equity)}`}
            style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}
          >
            <Icon name="wallet" size={20} />
            {balanceHidden || equity === null ? (
              <View style={{ flexDirection: "row", gap: 3 }}>
                {[0, 1, 2].map((i) => (
                  <View key={i} style={{ width: 6, height: 6, borderRadius: 6, backgroundColor: C.stone }} />
                ))}
              </View>
            ) : (
              <T step="small" weight="medium" figures>
                {money(equity)}
              </T>
            )}
          </View>
        )}
        <IconButton icon={open ? "close" : "menu"} label={open ? "Close menu" : "Open menu"} expanded={open} onPress={() => setOpen((o) => !o)} />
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
            gap: space[2],
            backgroundColor: C.paper,
            borderBottomWidth: 1,
            borderBottomColor: C.ink,
          }}
          accessibilityLabel="Main"
        >
          {signedIn && kind && (
            <T step="small" tone={C.inkSoft} style={{ marginBottom: space[2] }}>
              {kind === "practice" ? s("acct.practiceLine") : s("acct.phantomLine")}
            </T>
          )}
          {items.map((x) => (
            <Pressable
              key={x.id}
              accessibilityRole="link"
              onPress={() => {
                setOpen(false);
                if (x.href) router.push(x.href);
                else x.action?.();
              }}
              style={(st) => [{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }, ring((st as { focused?: boolean }).focused)]}
            >
              {(st) => (
                <T step="subtitle" tone={(st as { hovered?: boolean }).hovered ? C.ink : C.inkSoft}>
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

/** Real funds: an ink outline pill, so it never reads as the saffron Mock badge. */
export function LiveBadge() {
  return (
    <View style={{ height: 26, paddingHorizontal: space[3], borderRadius: radius.round, borderWidth: 1, borderColor: C.ink, justifyContent: "center" }}>
      <T step="label" weight="semibold">
        {s("badge.live")}
      </T>
    </View>
  );
}
