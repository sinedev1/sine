/**
 * How you trade (GET /agent/fingerprint): the trader's closed trades read
 * back as counted facts. On top, the period and how many trades it covers;
 * then the figures as small tiles, two to a row; then "Patterns worth
 * understanding", each a plain sentence with its sample under it.
 *
 * Under the minimum sample (`enough` false) the screen says how many trades
 * there are and that figures show from 8, and nothing else. No scores, no
 * verdicts: every sentence and figure is the backend's. Money figures (pnl)
 * follow hide the numbers. When the route is missing the screen says so in
 * one calm line.
 */
import { View } from "react-native";
import { router } from "expo-router";
import { useFingerprint, type Fingerprint } from "../api/fingerprint";
import { useRevealParam } from "../components/DebriefStory";
import { ListLabel, Page } from "../components/controls";
import { TileGrid } from "../components/HistoryFigures";
import { EmptyState } from "../components/Positions";
import { T } from "../components/primitives";
import { Card } from "../components/surface";
import { Arrive, RowsSkeleton } from "../lib/motion";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";

const periodLine = (f: Fingerprint) => (f.trades === 1 ? s("fp.period1", { days: f.period_days }) : s("fp.period", { trades: f.trades, days: f.period_days }));

export default function HowYouTradeScreen() {
  const userId = useSession().userId;
  const hidePnl = useHidden().pnl;
  const fp = useFingerprint(userId, useRevealParam());
  const f = fp.data;
  // a pattern that restates a figure already shown as a tile ("plan_share": "With a plan 1 of 9") is left out
  const patterns = f ? f.patterns.filter((p) => !f.stats.some((x) => x.key === p.id)) : [];

  return (
    <Page title={s("fp.title")} line={f && f.enough ? periodLine(f) : undefined} testID="how-you-trade" arrive={false}>
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : fp.phase === "loading" ? (
        <View accessibilityLabel={s("fp.loading")} style={{ marginTop: space[4] }}>
          <RowsSkeleton rows={3} />
        </View>
      ) : !f ? (
        <EmptyState line={s("fp.missing")} />
      ) : !f.enough ? (
        <Arrive style={{ marginTop: space[4], gap: space[2] }}>
          <T step="subtitle" weight="medium" accessibilityRole="header" testID="fp-few">
            {s("fp.few")}
          </T>
          <T step="body" tone={C.inkSoft} figures>
            {f.trades === 0 ? s("fp.fewA0", { days: f.period_days }) : f.trades === 1 ? s("fp.fewA1", { days: f.period_days }) : s("fp.fewA", { trades: f.trades, days: f.period_days })} {s("fp.fewB")}
          </T>
        </Arrive>
      ) : (
        <>
          <Arrive style={{ marginTop: space[4] }}>
            <TileGrid testID="fp-stats" tiles={f.stats.map((x) => ({ key: x.key, label: x.label, value: x.pnl && (hidePnl || f.hidden) ? null : x.value }))} />
          </Arrive>
          <Arrive index={1}>
            <ListLabel label={s("fp.patterns")} />
            {patterns.length === 0 ? (
              <T step="small" tone={C.inkSoft} style={{ paddingHorizontal: space[1] }}>
                {s("fp.noPatterns")}
              </T>
            ) : (
              <Card testID="fp-patterns">
                {patterns.map((p, i) => (
                  <View key={p.id} accessible style={{ paddingVertical: space[3], gap: 2, borderTopWidth: i ? 1 : 0, borderTopColor: C.sand }}>
                    <T step="body" figures>
                      {p.text}
                    </T>
                    <T step="small" tone={C.inkSoft} figures>
                      {p.sample}
                    </T>
                  </View>
                ))}
              </Card>
            )}
          </Arrive>
        </>
      )}
    </Page>
  );
}
