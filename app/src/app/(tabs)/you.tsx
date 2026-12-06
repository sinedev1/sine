/**
 * You: the reframed portfolio (GET /portfolio `reframed`) on the indigo hero,
 * then one raised card with the hide numbers switch and the Wallet row (it
 * opens the wallet page), each open position over its own plan, the latest
 * recap as one row, and the history, each group on its own raised card.
 * The gear opens settings.
 * Risk is never hidden: the closing-line sentence always shows.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import type { ReframedPosition } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { TokenIcon } from "../../brand/TokenIcon";
import { HiddenValue, ListLabel, ListRow, TabPage, Toggle } from "../../components/controls";
import { useToast } from "../../components/overlays";
import { ClosedRow, EmptyState, MarketSide, Pnl, toSide } from "../../components/Positions";
import { Badge, IconButton, LiveBadge, T } from "../../components/primitives";
import { ErrorState } from "../../components/status";
import { Card, HeroField } from "../../components/surface";
import { Arrive, RowsSkeleton, Skeleton } from "../../lib/motion";
import { money, pctFromPct, pnlText } from "../../lib/format";
import { fitFontSize } from "../../lib/hooks";
import { waveName } from "../../lib/markets";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, onHero, radius, space } from "../../theme/tokens";

const LEVEL_TONE = { ok: C.inkSoft, warn: C.trough, critical: C.trough, unknown: C.inkSoft } as const;

function PlanRow({ r, leverage, distance, first }: { r: ReframedPosition; leverage: number | null; distance: number | null; first?: boolean }) {
  return (
    <ListRow
      first={first}
      onPress={() => router.push({ pathname: "/market/[symbol]", params: { symbol: r.market } })}
      lead={<TokenIcon symbol={r.market} size={40} />}
      title={<MarketSide market={waveName(r.market)} side={toSide(r.side)} leverage={leverage} />}
      // risk is never hidden, and never cut: on its own line, wrapping if it must
      sub={
        <T step="small" tone={LEVEL_TONE[r.liquidation.level]} weight={r.liquidation.level === "ok" ? "regular" : "medium"} figures>
          {distance !== null ? s("pos.fromLine", { pct: pctFromPct(distance, 1) }) : r.liquidation.sentence}
        </T>
      }
      right={<Pnl value={r.pnl_over_horizon.usd} hidden={r.hidden} />}
    />
  );
}

export default function YouTab() {
  const { userId, hide, settings, updateSettings, setRevealed } = useSession();
  const { portfolio, open, history, refresh, simulated } = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const rf = portfolio.data?.reframed ?? null;
  const lev = (id: string) => open.find((p) => p.id === id)?.leverage ?? null;
  const dist = (id: string) => open.find((p) => p.id === id)?.liquidation_distance_pct ?? null;
  const positions = rf?.positions ?? [];
  const total = rf?.portfolio.total_pnl_usd ?? null;
  const equity = portfolio.data?.account.equity_usd ?? null;
  const [figureW, setFigureW] = useState(0);

  const gear = <IconButton icon="settings" label={s("you.settings")} size={44} onPress={() => router.push("/settings")} />;

  if (!userId) {
    return (
      <TabPage title={s("you.title")} right={gear} testID="you">
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      </TabPage>
    );
  }

  return (
    <TabPage title={s("you.title")} right={gear} testID="you" onRefresh={refresh}>
      {portfolio.loading && !rf ? (
        <View accessibilityLabel={s("pf.loading")} style={{ gap: space[4], marginTop: space[3] }}>
          <Skeleton width="100%" height={150} style={{ borderRadius: radius.lg }} />
          <RowsSkeleton rows={2} />
        </View>
      ) : !rf ? (
        <ErrorState failure={portfolio.error} onRetry={portfolio.refresh} />
      ) : (
        <>
          <Arrive>
            <HeroField testID="you-hero" style={{ marginTop: space[3], gap: space[2] }}>
              {/* the label with the percent beside it; the figure gets the whole width below */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <T step="small" tone={onHero.soft}>
                  {s("pf.overall")}
                </T>
                {!rf.portfolio.hidden && total !== null && rf.portfolio.total_pnl_pct != null && (
                  <View style={{ height: 24, paddingHorizontal: space[2], borderRadius: radius.round, justifyContent: "center", backgroundColor: total >= 0 ? C.crestSoft : C.troughSoft }}>
                    <T step="small" weight="semibold" tone={total >= 0 ? C.crest : C.trough} figures>
                      {`${total >= 0 ? "+" : "\u2212"}${pctFromPct(Math.abs(rf.portfolio.total_pnl_pct))}`}
                    </T>
                  </View>
                )}
              </View>
              {rf.portfolio.hidden ? (
                <HiddenValue step="subtitle" />
              ) : total === null ? (
                <T step="subtitle" tone={onHero.soft}>
                  {s("pos.pnlUnknown")}
                </T>
              ) : (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }} onLayout={(e) => setFigureW(e.nativeEvent.layout.width - 28 - space[2])}>
                  <Icon name={total >= 0 ? "arrow-up" : "arrow-down"} size={28} color={total >= 0 ? C.crest : C.trough} />
                  {/* shrinks to fit on one line (the web has no adjustsFontSizeToFit) */}
                  <T
                    step="title"
                    tone={onHero.text}
                    figures
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.6}
                    style={{ flexShrink: 1, fontSize: fitFontSize(pnlText(total), figureW, 36, 22), lineHeight: Math.round(fitFontSize(pnlText(total), figureW, 36, 22) * 1.15) }}
                  >
                    {pnlText(total)}
                  </T>
                </View>
              )}
              {rf.plan_score?.sentence ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[3] }}>
                  <View style={{ width: 22, height: 22, borderRadius: radius.round, backgroundColor: "rgba(250, 247, 241, 0.6)", alignItems: "center", justifyContent: "center" }}>
                    <Icon name="check" size={14} color={onHero.text} />
                  </View>
                  <T step="small" weight="medium" tone={onHero.text} figures style={{ flex: 1 }}>
                    {rf.plan_score.sentence}
                  </T>
                </View>
              ) : null}
            </HeroField>
          </Arrive>

          <Arrive index={1}>
            <Card style={{ marginTop: space[5] }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[4] }}>
                <View style={{ flex: 1 }}>
                  <T step="body" weight="medium">
                    {s("you.hide")}
                  </T>
                  <T step="small" tone={C.inkSoft}>
                    {s("you.hideLine")}
                  </T>
                </View>
                <Toggle
                  label={s("you.hide")}
                  value={hide !== "show"}
                  onChange={(v) => {
                    setRevealed(false);
                    updateSettings({ hide_pnl: v ? "all" : "show" }).catch(() => toast({ text: s("settings.saveFailed"), icon: "info", tone: "plain" }));
                  }}
                />
              </View>
              <ListRow
                testID="wallet-row"
                onPress={() => router.push("/wallet")}
                lead={
                  <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
                    <Icon name="wallet" size={22} color={C.hero} />
                  </View>
                }
                title={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                    <T step="body" weight="medium" numberOfLines={1}>
                      {s("wallet.title")}
                    </T>
                    {simulated === false ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
                  </View>
                }
                sub={
                  hidden.balances || equity === null ? (
                    s("wallet.rowLine")
                  ) : (
                    <T step="small" tone={C.inkSoft} figures numberOfLines={1}>
                      {`${s("wallet.value")} ${money(equity)}`}
                    </T>
                  )
                }
                right={<Icon name="chevron-right" size={20} color={C.inkSoft} />}
              />
            </Card>
          </Arrive>

          {positions.length > 0 && (
            <>
              <Arrive index={2}>
                <ListLabel label={s("pf.active")} />
              </Arrive>
              <Arrive index={3}>
                <Card testID="plans-card">
                  {positions.map((r, i) => (
                    <Arrive key={r.position_id} small index={i + 3}>
                      <PlanRow r={r.group === "long_term" ? { ...r, hidden: true } : r} leverage={lev(r.position_id)} distance={dist(r.position_id)} first={i === 0} />
                    </Arrive>
                  ))}
                </Card>
              </Arrive>
            </>
          )}

          <Arrive index={positions.length > 0 ? 4 : 2}>
          <ListLabel label={s("nav.recap")} />
          <Card>
          <ListRow
            first
            testID="recap-row"
            onPress={() => router.push("/recap")}
            lead={
              <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
                <Icon name="history" size={22} color={C.hero} />
              </View>
            }
            title={s("you.recap")}
            // the same words as the recap page
            sub={settings?.digest_cadence === "daily" ? s("recap.lineDaily") : s("recap.lineWeekly")}
            right={<Icon name="chevron-right" size={20} color={C.inkSoft} />}
          />
          </Card>
          </Arrive>

          <Arrive index={positions.length > 0 ? 5 : 3}>
          <ListLabel label={s("you.history")} />
          {history.length === 0 ? (
            <T step="body" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
              {s("empty.history")}
            </T>
          ) : (
            <Card testID="history-card">
              {history.map((p, i) => (
                <Arrive key={p.id} small index={i}>
                  <ClosedRow p={p} first={i === 0} hidePnl={hidden.pnl} />
                </Arrive>
              ))}
            </Card>
          )}
          </Arrive>
        </>
      )}
    </TabPage>
  );
}
