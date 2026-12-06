/**
 * The daily brief on Home (GET /agent/brief): what changed since the trader
 * last opened the app. When the backend says `show`, it takes the place of
 * "From your agent" for this visit: the greeting, the account's value and
 * its change since the last visit (hidden while the trader hides figures;
 * "Here's what changed while you were away." without them), then each section as one short titled line, and "Explore
 * your briefing", which opens the Agent tab with a prepared question. At most
 * three sections show at first (the open positions stay on the first screen
 * of a 375x812 phone); the rest are behind "Show all". Dismissible.
 *
 * POST /agent/brief/seen once it has been shown, so the next visit starts
 * from now. Loaded when Home mounts and when the app comes back to the
 * foreground; never polled. A missing route or any failure shows nothing,
 * and Home is exactly as it was.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { BRIEF_SHOWN, briefRows, fetchBrief, markBriefSeen, type DailyBriefData } from "../api/brief";
import { Icon } from "../brand/Icon";
import { Arrive } from "../lib/motion";
import { signedMoney } from "../lib/homeView";
import { money } from "../lib/format";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { askAgent } from "./AgentBrief";
import { IconButton, LinkButton, T } from "./primitives";
import { Card } from "./surface";

/** The brief to show on this visit, or null; `dismiss` puts "From your agent" back. */
export function useDailyBrief(): { brief: DailyBriefData | null; dismiss: () => void } {
  const { userId } = useSession();
  // kept with the account it was loaded for, so another sign-in never sees it
  const [got, setGot] = useState<{ user: string; brief: DailyBriefData | null } | null>(null);
  const brief = got && got.user === userId ? got.brief : null;
  const seen = useRef(new Set<string>());
  const load = useCallback(() => {
    if (!userId) return;
    fetchBrief()
      .then((b) => setGot({ user: userId, brief: b && b.show ? b : null }))
      .catch(() => setGot({ user: userId, brief: null }));
  }, [userId]);
  useEffect(() => {
    load();
    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active") load();
    });
    return () => sub.remove();
  }, [load]);
  // shown: this visit is the new "last opened" (once per brief)
  useEffect(() => {
    if (!brief) return;
    const k = brief.as_of || brief.greeting;
    if (seen.current.has(k)) return;
    seen.current.add(k);
    markBriefSeen().catch(() => {});
  }, [brief]);
  const dismiss = useCallback(() => setGot((g) => (g ? { ...g, brief: null } : g)), []);
  return { brief, dismiss };
}

export function DailyBrief({ brief, onDismiss }: { brief: DailyBriefData; onDismiss: () => void }) {
  const [all, setAll] = useState(false);
  const { rows, more } = briefRows(brief.sections, all);
  // the value hides with the balances; its change is a result, so it hides with P&L too
  const hide = useHidden();
  const value = hide.balances ? null : (brief.account?.value_usd ?? null);
  const change = value === null || hide.pnl || brief.hidden ? null : (brief.account?.change_usd ?? null);
  return (
    <Arrive small>
      <Card testID="daily-brief" style={{ marginTop: space[3], paddingTop: space[3], paddingBottom: space[3], gap: space[2] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Icon name="agent" size={16} color={C.hero} />
          <T step="body" weight="semibold" accessibilityRole="header" style={{ flex: 1 }}>
            {brief.greeting}
          </T>
          <View style={{ marginRight: -space[2] }}>
            <IconButton icon="close" label={s("dailyBrief.dismiss")} size={36} iconSize={18} color={C.inkSoft} onPress={onDismiss} />
          </View>
        </View>
        {value !== null ? (
          <T step="small" tone={C.inkSoft} figures style={{ marginTop: -space[2] }}>
            {s("dailyBrief.account", { value: money(value) })}
            {change !== null ? (
              <>
                {" · "}
                <T step="small" weight="medium" figures tone={change > 0 ? C.crest : change < 0 ? C.trough : C.inkSoft}>
                  {s("dailyBrief.change", { change: signedMoney(change) })}
                </T>
              </>
            ) : null}
          </T>
        ) : (
          <T step="small" tone={C.inkSoft} style={{ marginTop: -space[2] }}>
            {s("dailyBrief.away")}
          </T>
        )}
        <View style={{ gap: space[2] }}>
          {rows.map((r, i) => (
            <View key={`${r.key}:${i}`} accessible accessibilityLabel={`${r.title}. ${r.body}`}>
              <T step="small" figures>
                <T step="small" weight="semibold">
                  {r.title}
                </T>
                {`  ${r.body}`}
              </T>
            </View>
          ))}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[4], minHeight: 32 }}>
          <LinkButton label={s("dailyBrief.explore")} onPress={() => askAgent(s("dailyBrief.exploreQ"))} />
          {(more > 0 || all) && brief.sections.length > BRIEF_SHOWN && (
            <LinkButton label={all ? s("overview.showLess") : s("overview.showAll", { n: brief.sections.length })} onPress={() => setAll((v) => !v)} />
          )}
        </View>
      </Card>
    </Arrive>
  );
}
