/**
 * You: the reframed portfolio (GET /portfolio `reframed`) with the hide
 * numbers switch beside it, each open position over its own plan, the latest
 * recap as one row, and the history. A Wallet row opens the wallet page.
 * The gear opens settings.
 * Risk is never hidden: the closing-line sentence always shows.
 */
import { View } from "react-native";
import { router } from "expo-router";
import type { ReframedPosition } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { TokenIcon } from "../../brand/TokenIcon";
import { HiddenValue, ListLabel, ListRow, TabPage, Toggle } from "../../components/controls";
import { useToast } from "../../components/overlays";
import { ClosedRow, EmptyState, Pnl, SideTag, toSide } from "../../components/Positions";
import { Badge, IconButton, LiveBadge, T } from "../../components/primitives";
import { ErrorState } from "../../components/status";
import { Arrive, RowsSkeleton, Skeleton } from "../../lib/motion";
import { money, pctFromPct, pnlText } from "../../lib/format";
import { waveName } from "../../lib/markets";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, radius, space } from "../../theme/tokens";

const LEVEL_TONE = { ok: C.inkSoft, warn: C.trough, critical: C.trough, unknown: C.inkSoft } as const;

function PlanRow({ r, leverage, distance, first }: { r: ReframedPosition; leverage: number | null; distance: number | null; first?: boolean }) {
  return (
    <ListRow
      first={first}
      onPress={() => router.push({ pathname: "/market/[symbol]", params: { symbol: r.market } })}
      lead={<TokenIcon symbol={r.market} size={40} />}
      title={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="body" weight="medium" numberOfLines={1}>
            {waveName(r.market)}
          </T>
          {leverage !== null && <SideTag side={toSide(r.side)} amplitude={leverage} />}
        </View>
      }
      // risk is never hidden
      sub={
        <T step="small" tone={LEVEL_TONE[r.liquidation.level]} weight={r.liquidation.level === "ok" ? "regular" : "medium"} figures numberOfLines={distance !== null ? 1 : 2}>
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
          <View style={{ marginTop: space[3], padding: space[5], borderRadius: radius.lg, backgroundColor: C.sand, gap: space[2] }}>
            <T step="small" tone={C.inkSoft}>
              {s("pf.overall")}
            </T>
            {rf.portfolio.hidden ? (
              <HiddenValue step="subtitle" />
            ) : total === null ? (
              <T step="subtitle" tone={C.inkSoft}>
                {s("pos.pnlUnknown")}
              </T>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <Icon name={total >= 0 ? "arrow-up" : "arrow-down"} size={28} color={total >= 0 ? C.crest : C.trough} />
                <T step="title" tone={total >= 0 ? C.crest : C.trough} figures numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ flexShrink: 1 }}>
                  {pnlText(total)}
                </T>
                {rf.portfolio.total_pnl_pct != null && (
                  <T step="body" tone={total >= 0 ? C.crest : C.trough} figures>
                    {pctFromPct(Math.abs(rf.portfolio.total_pnl_pct))}
                  </T>
                )}
              </View>
            )}
            {rf.plan_score?.sentence ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[1] }}>
                <Icon name="check" size={16} color={C.hero} />
                <T step="small" weight="medium" figures style={{ flex: 1 }}>
                  {rf.plan_score.sentence}
                </T>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], marginTop: space[3], paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.stone }}>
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
          </View>
          </Arrive>

          <Arrive index={1}>
            <View style={{ marginTop: space[3] }}>
              <ListRow
                first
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
            </View>
          </Arrive>

          {positions.length > 0 && (
            <>
              <Arrive index={2}>
                <ListLabel label={s("pf.active")} />
              </Arrive>
              {positions.map((r, i) => (
                <Arrive key={r.position_id} index={i + 3}>
                  <PlanRow r={r.group === "long_term" ? { ...r, hidden: true } : r} leverage={lev(r.position_id)} distance={dist(r.position_id)} first={i === 0} />
                </Arrive>
              ))}
            </>
          )}

          <Arrive index={3 + positions.length}>
          <ListLabel label={s("nav.recap")} />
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
          </Arrive>

          <Arrive index={4 + positions.length}>
          <ListLabel label={s("you.history")} />
          {history.length === 0 ? (
            <T step="body" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
              {s("empty.history")}
            </T>
          ) : (
            history.map((p, i) => <ClosedRow key={p.id} p={p} first={i === 0} hidePnl={hidden.pnl} />)
          )}
          </Arrive>
        </>
      )}
    </TabPage>
  );
}
