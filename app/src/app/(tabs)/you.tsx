/**
 * You, in the audit's order: performance on the pastel hero, the Wallet row,
 * open positions (each over its own plan), the latest recap and Playbooks as
 * compact rows, trading history, then the hide-the-numbers control on its own card.
 *
 * Title system: TabPage's title (the `pageTitle` step, 30pt) for a tab, the
 * header title for pushed screens.
 *
 * Performance says only what is known (lib/accountView performanceState):
 * practice accounts have a starting balance, so the return since you started;
 * a live Phoenix account has no deposit history in sine, so it shows the
 * unrealized P&L on open positions and says why the total is missing.
 *
 * Hide the numbers has one source of truth, settings.hide_pnl on the server
 * (PUT /settings): the row shows the current mode and a sheet sets any of the
 * three, the same list as Settings. Risk is never hidden.
 */
import { useState } from "react";
import { Pressable, View } from "react-native";
import { router } from "expo-router";
import type { Settings } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { EmptyNote, OptionList } from "../../components/AccountControls";
import { HiddenValue, ListLabel, ListRow, TabPage } from "../../components/controls";
import { Sheet, useToast } from "../../components/overlays";
import { ClosedRow, EmptyState, OpenPositionsCard, OpenPositionsHeader } from "../../components/Positions";
import { Badge, IconButton, LinkButton, LiveBadge, ring, T } from "../../components/primitives";
import { ErrorState } from "../../components/status";
import { Card, HeroField } from "../../components/surface";
import { performanceState } from "../../lib/accountView";
import { Arrive, RowsSkeleton, Skeleton } from "../../lib/motion";
import { money, pctFromPct, pnlText } from "../../lib/format";
import { fitFontSize } from "../../lib/hooks";
import { useAccount } from "../../session/AccountProvider";
import { useHidden, useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, onHero, radius, space } from "../../theme/tokens";


const HIDE_OPTIONS = () =>
  [
    { value: "show", label: s("settings.hideShow"), line: s("settings.hideShowLine") },
    { value: "positions", label: s("settings.hidePositions"), line: s("settings.hidePositionsLine") },
    { value: "all", label: s("settings.hideAll"), line: s("settings.hideAllLine") },
  ] as { value: Settings["hide_pnl"]; label: string; line: string }[];

/** A big signed figure with its arrow; shrinks to fit one line. */
function BigPnl({ value }: { value: number }) {
  const [w, setW] = useState(0);
  const size = fitFontSize(pnlText(value), w, 36, 22);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }} onLayout={(e) => setW(e.nativeEvent.layout.width - 28 - space[2])}>
      <Icon name={value >= 0 ? "arrow-up" : "arrow-down"} size={28} color={value >= 0 ? C.crest : C.trough} />
      <T step="title" tone={onHero.text} figures numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ flexShrink: 1, fontSize: size, lineHeight: Math.round(size * 1.15) }}>
        {pnlText(value)}
      </T>
    </View>
  );
}

export default function YouTab() {
  const { userId, hide, settings, updateSettings, revealed, setRevealed } = useSession();
  const { portfolio, open, history, refresh, simulated } = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const [hideOpen, setHideOpen] = useState(false);
  const rf = portfolio.data?.reframed ?? null;
  const positions = rf?.positions ?? [];
  const total = rf?.portfolio.total_pnl_usd ?? null;
  const openPnl = rf?.portfolio.open_pnl_usd ?? null;
  const equity = portfolio.data?.account.equity_usd ?? null;
  const live = simulated === false;

  // 44pt target, the glyph at 24
  const gear = <IconButton icon="settings" label={s("you.settings")} size={44} onPress={() => router.push("/settings")} />;

  if (!userId) {
    return (
      <TabPage title={s("you.title")} right={gear} testID="you">
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      </TabPage>
    );
  }

  const perf = rf ? performanceState({ hidden: rf.portfolio.hidden, total, openPnl, openCount: positions.length }) : null;
  const hideLabel = HIDE_OPTIONS().find((o) => o.value === hide)?.label ?? s("settings.hideShow");

  return (
    <TabPage title={s("you.title")} right={gear} testID="you" onRefresh={refresh}>
      {portfolio.loading && !rf ? (
        <View accessibilityLabel={s("pf.loading")} style={{ gap: space[4], marginTop: space[3] }}>
          <Skeleton width="100%" height={130} style={{ borderRadius: radius.lg }} />
          <RowsSkeleton rows={2} />
        </View>
      ) : !rf ? (
        <ErrorState failure={portfolio.error} onRetry={portfolio.refresh} />
      ) : (
        <>
          {/* performance */}
          <Arrive>
            <HeroField testID="you-hero" style={{ marginTop: space[3], gap: space[2] }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <T step="small" tone={onHero.soft}>
                  {perf === "openOnly" ? s("you.unrealized") : s("pf.overall")}
                </T>
                {/* no pill when the return rounds to 0.00% (it would read "−0.00%" beside a loss) */}
                {perf === "total" && rf.portfolio.total_pnl_pct != null && Math.abs(rf.portfolio.total_pnl_pct) >= 0.005 && (
                  <View style={{ height: 24, paddingHorizontal: space[2], borderRadius: radius.round, justifyContent: "center", backgroundColor: total! >= 0 ? C.crestSoft : C.troughSoft }}>
                    <T step="small" weight="semibold" tone={total! >= 0 ? C.crest : C.trough} figures>
                      {`${total! >= 0 ? "+" : "−"}${pctFromPct(Math.abs(rf.portfolio.total_pnl_pct))}`}
                    </T>
                  </View>
                )}
              </View>
              {perf === "hidden" ? (
                <HiddenValue step="subtitle" />
              ) : perf === "total" ? (
                <BigPnl value={total!} />
              ) : perf === "openOnly" ? (
                <BigPnl value={openPnl!} />
              ) : (
                <T step="bodyL" weight="medium" tone={onHero.text}>
                  {s("you.noOpen")}
                </T>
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
            {/* why there is no total, off the waves */}
            {(perf === "openOnly" || perf === "noHistory") && live && (
              <T step="small" tone={C.inkSoft} style={{ marginTop: space[3], paddingHorizontal: space[1] }}>
                {s("you.noTotalLive")}
              </T>
            )}
          </Arrive>

          {/* wallet */}
          <Arrive index={1}>
            <Card style={{ marginTop: space[5] }}>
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
                    {live ? <LiveBadge label={s("badge.live")} /> : <Badge label={s("badge.practice")} />}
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

          {/* open positions */}
          {open.length > 0 && (
            <Arrive index={2}>
              <OpenPositionsHeader count={open.length} />
              <OpenPositionsCard
                testID="plans-card"
                positions={open}
                hidePnl={hidden.pnl}
                warnPct={settings?.triggers.liq_distance.warn_pct}
                onOpen={(p) => router.push({ pathname: "/market/[symbol]", params: { symbol: p.market } })}
              />
            </Arrive>
          )}

          {/* latest recap: a compact row, quieter than the positions */}
          <Arrive index={positions.length > 0 ? 3 : 2}>
            <Pressable
              testID="recap-row"
              onPress={() => router.push("/recap")}
              accessibilityRole="button"
              accessibilityLabel={s("you.recap")}
              style={(st) => [
                { marginTop: space[5], minHeight: 48, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[1], opacity: st.pressed ? 0.6 : 1 },
                ring((st as { focused?: boolean }).focused),
              ]}
            >
              <Icon name="history" size={20} color={C.hero} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T step="body" weight="medium" numberOfLines={1}>
                  {s("you.recap")}
                </T>
                <T step="small" tone={C.inkSoft} numberOfLines={1}>
                  {settings?.digest_cadence === "daily" ? s("recap.lineDaily") : s("recap.lineWeekly")}
                </T>
              </View>
              <Icon name="chevron-right" size={20} color={C.inkSoft} />
            </Pressable>
            {/* playbooks: the trader's named setups and how they went */}
            <Pressable
              testID="playbooks-row"
              onPress={() => router.push("/playbooks")}
              accessibilityRole="button"
              accessibilityLabel={s("you.playbooks")}
              style={(st) => [
                { minHeight: 48, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[1], marginTop: space[2], opacity: st.pressed ? 0.6 : 1 },
                ring((st as { focused?: boolean }).focused),
              ]}
            >
              <Icon name="plan" size={20} color={C.hero} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T step="body" weight="medium" numberOfLines={1}>
                  {s("you.playbooks")}
                </T>
                <T step="small" tone={C.inkSoft} numberOfLines={1}>
                  {s("you.playbooksLine")}
                </T>
              </View>
              <Icon name="chevron-right" size={20} color={C.inkSoft} />
            </Pressable>
            {/* how you trade: patterns from the closed trades, as counted facts */}
            <Pressable
              testID="how-you-trade-row"
              onPress={() => router.push("/how-you-trade")}
              accessibilityRole="button"
              accessibilityLabel={s("you.howYouTrade")}
              style={(st) => [
                { minHeight: 48, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[1], marginTop: space[2], opacity: st.pressed ? 0.6 : 1 },
                ring((st as { focused?: boolean }).focused),
              ]}
            >
              <Icon name="line-chart" size={20} color={C.hero} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T step="body" weight="medium" numberOfLines={1}>
                  {s("you.howYouTrade")}
                </T>
                <T step="small" tone={C.inkSoft} numberOfLines={1}>
                  {s("you.howYouTradeLine")}
                </T>
              </View>
              <Icon name="chevron-right" size={20} color={C.inkSoft} />
            </Pressable>
            {/* what sine remembers: notes, rules and plans the agent keeps in mind */}
            <Pressable
              testID="memory-row"
              onPress={() => router.push("/memory")}
              accessibilityRole="button"
              accessibilityLabel={s("mem.title")}
              style={(st) => [
                { minHeight: 48, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[1], marginTop: space[2], opacity: st.pressed ? 0.6 : 1 },
                ring((st as { focused?: boolean }).focused),
              ]}
            >
              <Icon name="agent" size={20} color={C.hero} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T step="body" weight="medium" numberOfLines={1}>
                  {s("mem.title")}
                </T>
                <T step="small" tone={C.inkSoft} numberOfLines={1}>
                  {s("mem.rowLine")}
                </T>
              </View>
              <Icon name="chevron-right" size={20} color={C.inkSoft} />
            </Pressable>
          </Arrive>

          {/* trading history */}
          <Arrive index={positions.length > 0 ? 4 : 3}>
            <ListLabel label={s("you.history")} />
            {live ? (
              <EmptyNote icon="history" title={s("you.historyLiveEmpty")} line={s("wallet.historyLiveEmpty")} />
            ) : history.length === 0 ? (
              <EmptyNote icon="history" title={s("you.historyEmpty")} line={s("you.historyEmptyLine")} />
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

          {/* visibility, on its own card */}
          <Arrive index={positions.length > 0 ? 5 : 4}>
            <Card style={{ marginTop: space[6] }}>
              <ListRow
                first
                testID="hide-row"
                onPress={() => setHideOpen(true)}
                accessibilityLabel={`${s("you.hide")}: ${hideLabel}`}
                lead={
                  <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
                    <Icon name={hide === "show" ? "eye" : "eye-off"} size={22} color={C.hero} />
                  </View>
                }
                title={s("you.hide")}
                sub={hideLabel}
                right={<Icon name="chevron-right" size={20} color={C.inkSoft} />}
              />
            </Card>
            <T step="small" tone={C.inkSoft} style={{ marginTop: space[2], paddingHorizontal: space[1] }}>
              {s("you.hideLine")}
            </T>
            {hide !== "show" && revealed && (
              <View style={{ marginTop: space[2], paddingHorizontal: space[1] }}>
                <LinkButton label={s("hide.hideAgain")} onPress={() => setRevealed(false)} />
              </View>
            )}
          </Arrive>
        </>
      )}

      <Sheet visible={hideOpen} title={s("you.hide")} onClose={() => setHideOpen(false)} testID="hide-sheet">
        <T step="small" tone={C.inkSoft} style={{ marginBottom: space[2] }}>
          {s("you.hideLine")}
        </T>
        <OptionList<Settings["hide_pnl"]>
          label={s("you.hide")}
          value={hide}
          options={HIDE_OPTIONS()}
          onChange={(v) => {
            setRevealed(false);
            setHideOpen(false);
            updateSettings({ hide_pnl: v }).catch(() => toast({ text: s("settings.saveFailed"), icon: "info", tone: "plain" }));
          }}
        />
      </Sheet>
    </TabPage>
  );
}
