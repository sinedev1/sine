/**
 * One market, on one phone screen: the big price and its 24 hour move, what
 * the agent has to say here (how unusual today's move is, its latest note on
 * this market, and "Ask the agent"), the candle chart with small timeframe pills, your position here as one card,
 * then the Stats (funding, open interest, volume, ranges, venues; see
 * MarketStats) and the data attribution, all on the page with no extra tap.
 * Long and Short sit in a bar at the bottom; with a position open the bar
 * closes it.
 *
 * Motion: the sections arrive one after another when the price first comes
 * in (price, the agent, the chart, your position, the stats); a timeframe
 * change dims the old candles and cross-fades the new ones in; a hairline
 * fades in under the header on scroll.
 *
 * Rendering: the polls (price, candles, account) re-render this screen every
 * few seconds. The charts are memoized and get stable props (the position
 * object is memoized on its numbers, onScrub is a state setter), so a poll or
 * a tap in a sheet does not redraw a hundred-odd SVG nodes.
 *
 * Data: GET /markets/:symbol (price, funding, context), /markets/:symbol/history
 * (the line), /portfolio via AccountProvider (the position), the agent feed via
 * AgentFeedProvider, and /positions/:id/thesis for the plan's one line.
 * Without real price data the chart says so; it never draws a made-up line.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { rememberedInterval, rememberInterval, CANDLE_INTERVALS, useCandles, type Candle, type CandleInterval } from "../api/candles";
import { useHistory, useMarket, useMarkets } from "../api/hooks";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { ScreenHeader } from "../components/controls";
import { Sheet, SHEET_LEAVE_MS, TipTag, useToast } from "../components/overlays";
import { MarketStats } from "../components/MarketStats";
import { Pnl, SideTag, toSide } from "../components/Positions";
import { Button, LinkButton, Pill, ring, T } from "../components/primitives";
import { AlertDetailSheet } from "../components/chat/AlertDetail";
import { ErrorState, StaleNote } from "../components/status";
import { ThesisSheet } from "../components/ThesisSheet";
import { Figure } from "../components/TradeDialogs";
import { CandleChart, IntervalPills } from "../components/CandleChart";
import { WaveChart, type StagePosition } from "../components/WaveChart";
import { money, pctFromPct, priceParts, priceText } from "../lib/format";
import { useNow } from "../lib/hooks";
import { Arrive, CrossFade, FadeTo, haptic, PressableScale, ScrollHairline, SettleText, Skeleton, useScrollHairline } from "../lib/motion";
import { isPracticeOnly, waveName } from "../lib/markets";
import { historySeries } from "../lib/series";
import { useAccount } from "../session/AccountProvider";
import { useAgentFeed } from "../session/AgentFeedProvider";
import type { AgentMessage } from "../api/types";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, font, radius, space, text } from "../theme/tokens";
import { useCloseFlow } from "../trading/useCloseFlow";


/** `openPlan`: a position id; its plan sheet opens once that position is on screen (from the agent's "write a plan" action). */
export function MarketScreen({ symbol, openPlan = null }: { symbol: string; openPlan?: string | null }) {
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const markets = useMarkets();
  const detail = useMarket(symbol);
  const now = useNow(30_000);
  const [interval, setIntervalId] = useState<CandleInterval>(rememberedInterval);
  const pickInterval = (i: CandleInterval) => {
    rememberInterval(i);
    setIntervalId(i);
  };
  const candles = useCandles(symbol, interval);
  // while a new timeframe loads, the old candles stay on screen, faded
  const candleRows = candles.data ? candles.data.candles : null;
  const switching = !!candles.data && candles.data.interval !== interval;
  const useLine = !!candles.data?.unavailable || (!!candles.error && !candles.data);
  // the wave line from /history is the fallback while the candles endpoint is missing
  const timeframe = CANDLE_INTERVALS.find((x) => x.id === interval)?.history ?? "1h";
  const history = useHistory(symbol, timeframe, useLine);
  const [scrub, setScrub] = useState<Candle | null>(null);
  const [sheet, setSheet] = useState<"position" | null>(null);
  const [plan, setPlan] = useState<"new" | "edit" | null>(null);
  const [chartW, setChartW] = useState(0);
  const [note, setNote] = useState<AgentMessage | null>(null);
  const close = useCloseFlow();
  const { scrollProps, hairline } = useScrollHairline();
  const agentNote = useAgentFeed().latestFor(symbol);

  const signedIn = session.status === "signedIn";
  const summary = markets.data?.markets.find((m) => m.symbol === symbol) ?? null;
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? summary?.price_usd ?? null;
  const change = d?.price.change_24h_pct ?? summary?.change_24h_pct ?? null;
  const rising = (change ?? 0) >= 0;
  const position = account.open.find((p) => p.market === symbol) ?? null;
  const posId = position?.id ?? null;
  const planTarget = useMemo(
    () => (position ? { id: position.id, market: position.market, side: position.side, entry_price: position.entry_price } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [posId, position?.market, position?.side, position?.entry_price],
  );

  // opened for a plan (the agent's "write a plan"): open the sheet once the position is here, once per request
  // (adjusted while rendering, once the open positions are known, so the sheet opens with the screen)
  const [planHandled, setPlanHandled] = useState<{ id: string; found: boolean } | null>(null);
  if (openPlan && account.portfolio.data && planHandled?.id !== openPlan) {
    const found = !!position && position.id === openPlan;
    setPlanHandled({ id: openPlan, found });
    if (found) setPlan(position.has_thesis ? "edit" : "new");
  }
  const planGone = planHandled && !planHandled.found ? planHandled.id : null;
  useEffect(() => {
    if (planGone) toast({ text: s("chat.planGone"), icon: "info", tone: "plain" });
  }, [planGone, toast]);

  // the plan's one line, when there is one
  const [reasoning, setReasoning] = useState<string | null>(null);
  const planKey = position?.has_thesis ? position.id : null;
  useEffect(() => {
    setReasoning(null);
    if (!planKey) return;
    let alive = true;
    api
      .thesis(planKey)
      .then((r) => alive && setReasoning(r.thesis?.reasoning ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [planKey, plan]);

  // memoized on its numbers: a new object on every poll would redraw the chart
  const hasPrice = price !== null;
  const pSide = position?.side ?? null;
  const pLev = position?.leverage ?? 0;
  const pEntry = position?.entry_price ?? 0;
  const pLiq = position?.liquidation_price ?? null;
  const pOpened = position?.opened_at ?? null;
  const pPnl = position?.unrealized_pnl_usd ?? null;
  const pHidden = hidden.pnl || !!position?.hidden;
  const [mountedAt] = useState(() => Date.now());
  const stagePosition = useMemo<StagePosition | null>(
    () =>
      pSide && hasPrice
        ? {
            side: toSide(pSide),
            amplitude: pLev,
            entry: pEntry,
            liquidation: pLiq,
            openedAt: pOpened ? Date.parse(pOpened) : mountedAt,
            pnl: pPnl,
            pnlHidden: pHidden,
          }
        : null,
    [pSide, hasPrice, pLev, pEntry, pLiq, pOpened, pPnl, pHidden, mountedAt],
  );

  const real = history.data && history.data.symbol === symbol && history.data.window === timeframe ? history.data : null;
  // only real prices: with no history there is no line (never a made-up one)
  const series = useMemo(() => (price !== null && real && real.points.length > 1 ? historySeries(real.points, price) : []), [price, real]);
  const candlesReady = !useLine && !!candleRows && candleRows.length > 1;
  const lineReady = useLine && series.length > 1;
  const chartLoading = (!useLine && candles.loading) || (useLine && history.loading && !real);
  const move24h = d?.volatility.move_24h.sentence ?? null;

  const practice = isPracticeOnly(d ?? summary);

  const unknown = detail.error?.kind === "http" && detail.error.code === "unknown_market";
  const stale = !!d && !!detail.error && !unknown;
  const parts = price !== null ? priceParts(symbol, price) : null;
  // the chart takes what is left on a phone: smaller when a position card is shown
  // the chart takes what is left of one phone screen (about 40 to 45 percent), less when a position card is shown
  const chartH = Math.round(Math.min(winH * 0.48, Math.max(200, winH - insets.top - insets.bottom - 400 - (position ? 160 : 0))));
  const order = (side: "crest" | "trough") => router.push({ pathname: "/order/[symbol]", params: { symbol, side: side === "crest" ? "long" : "short" } });
  const closeSheet = useCallback(() => setSheet(null), []);
  const closePlan = useCallback(() => setPlan(null), []);
  const refreshAccount = account.refresh;
  const planSaved = useCallback(() => {
    refreshAccount();
    haptic.success();
    toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
  }, [refreshAccount, toast]);
  const intervalSpoken = CANDLE_INTERVALS.find((x) => x.id === interval)?.spoken;
  const candleAria = price !== null ? `${waveName(symbol)}, ${priceText(symbol, price)}, ${intervalSpoken} candles` : "";

  return (
    <View testID="market" style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      <ScreenHeader
        title={
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
            <TokenIcon symbol={symbol} size={28} />
            <T step="bodyL" weight="medium">
              {waveName(symbol)}
            </T>
            {practice && <TipTag label={s("market.practiceOnly")} text={s("market.practiceOnlyTip")} />}
          </View>
        }
      />
      <ScrollHairline style={hairline} />
      {stale && <StaleNote />}
      {unknown ? (
        <ErrorState failure={null} title={s("app.errorUnknownMarket")} onRetry={() => router.replace("/")} />
      ) : price === null || !parts ? (
        detail.loading ? (
          <MarketSkeleton chartH={chartH} />
        ) : (
          <ErrorState failure={detail.error} onRetry={detail.refresh} />
        )
      ) : (
        <Animated.ScrollView {...scrollProps} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[7] }}>
          {/* price, or the held candle */}
          <Arrive>
          <SettleText
            value={scrub ? null : price}
            accessibilityLabel={`${s("market.price")} ${priceText(symbol, scrub ? scrub.c : price)}`}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            style={[text("displayXl", { size: 52, line: 1.15 }), { fontVariant: ["tabular-nums"], marginTop: space[1] }]}
          >
            {(scrub ? priceParts(symbol, scrub.c) : parts).whole}
            <T style={{ fontSize: 24, lineHeight: 60, fontFamily: font.medium, color: C.inkSoft, fontVariant: ["tabular-nums"] }}>{(scrub ? priceParts(symbol, scrub.c) : parts).fraction}</T>
          </SettleText>
          {scrub ? (
            <T step="small" tone={C.inkSoft} figures numberOfLines={1} style={{ marginTop: space[1] }}>
              {new Date(scrub.t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · O {priceText(symbol, scrub.o)} H {priceText(symbol, scrub.h)} L {priceText(symbol, scrub.l)}
            </T>
          ) : change !== null ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], marginTop: space[1] }}>
              <Icon name={rising ? "arrow-up" : "arrow-down"} size={16} color={rising ? C.crest : C.trough} />
              <T step="small" weight="medium" tone={rising ? C.crest : C.trough} figures>
                {rising ? s("extra.rising") : s("extra.falling")} {pctFromPct(Math.abs(change))}
              </T>
              <T step="small" tone={C.inkSoft}>
                {s("market.today")}
              </T>
            </View>
          ) : null}
          </Arrive>

          {/* the agent here: how unusual today is, its latest note on this market, and a way to ask */}
          {!scrub && (move24h || agentNote || signedIn) && (
            <Arrive index={1} style={{ marginTop: space[3], gap: space[2] }}>
              {move24h && (
                <T testID="move-24h" step="small" tone={C.inkSoft} figures>
                  {move24h}
                </T>
              )}
              {agentNote && <NoteCard m={agentNote} onPress={() => setNote(agentNote)} />}
              {signedIn && (
                <View style={{ flexDirection: "row" }}>
                  <Pill
                    variant="small"
                    icon="agent"
                    label={s("market.askAgent")}
                    accessibilityLabel={s("market.askAgentLabel", { market: waveName(symbol) })}
                    onPress={() => router.navigate({ pathname: "/agent", params: { market: symbol, ask: String(Date.now()) } })}
                  />
                </View>
              )}
            </Arrive>
          )}

          {/* chart: candles, or the line from /history while candles are not served; real data only */}
          <Arrive index={2}>
          <View style={{ marginTop: space[3], height: chartH }} onLayout={(e) => setChartW(e.nativeEvent.layout.width)}>
            {chartW > 0 && candlesReady && candleRows ? (
              // while a new timeframe loads the old candles dim; the new ones fade up in their place
              <FadeTo opacity={switching ? 0.35 : 1}>
              <CrossFade swapKey={candles.data!.interval}>
                <CandleChart
                  width={chartW}
                  height={chartH}
                  symbol={symbol}
                  candles={candleRows}
                  price={price}
                  position={stagePosition}
                  onScrub={setScrub}
                  aria={candleAria}
                />
              </CrossFade>
              </FadeTo>
            ) : chartW > 0 && lineReady ? (
              <WaveChart
                width={chartW}
                height={chartH}
                symbol={symbol}
                series={series}
                timeframe={timeframe}
                now={now}
                position={stagePosition}
                aria={`${waveName(symbol)}, ${priceText(symbol, price)}`}
              />
            ) : chartW > 0 && chartLoading ? (
              <Skeleton width="100%" height={chartH} style={{ borderRadius: radius.lg }} />
            ) : chartW > 0 ? (
              <View testID="chart-empty" style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space[2], borderRadius: radius.lg, backgroundColor: C.shell }}>
                <Icon name="markets" size={28} color={C.inkSoft} />
                <T step="small" tone={C.inkSoft} style={{ textAlign: "center", paddingHorizontal: space[5] }}>
                  {s("market.noChart")}
                </T>
              </View>
            ) : null}
          </View>
          <View style={{ marginTop: space[2] }}>
            <IntervalPills value={interval} onChange={pickInterval} />
          </View>
          </Arrive>

          {/* your position here */}
          {position && (
            <Arrive index={3}>
            <PressableScale
              testID="position-card"
              scaleTo={0.98}
              onPress={() => setSheet("position")}
              accessibilityRole="button"
              accessibilityHint={s("pos.detail")}
              style={(st) => [
                {
                  marginTop: space[4],
                  padding: space[4],
                  borderRadius: radius.lg,
                  backgroundColor: st.pressed ? C.stone : C.sand,
                  gap: space[2],
                } as ViewStyle,
                ring(st.focused),
              ]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
                <SideTag side={toSide(position.side)} amplitude={position.leverage} step="body" />
                <Pnl value={position.unrealized_pnl_usd} hidden={hidden.pnl || position.hidden} />
              </View>
              <T step="small" tone={C.inkSoft} figures numberOfLines={1}>
                {[
                  `${s("extra.entryLine")} ${priceText(symbol, position.entry_price)}`,
                  position.liquidation_distance_pct != null ? s("pos.fromLine", { pct: pctFromPct(position.liquidation_distance_pct, 1) }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </T>
              {reasoning ? (
                <T step="small" numberOfLines={1} style={{ fontStyle: "italic" }}>
                  “{reasoning}”
                </T>
              ) : !position.has_thesis ? (
                <T step="small" weight="medium" tone={C.hero}>
                  {s("pos.addPlan")}
                </T>
              ) : null}
            </PressableScale>
            </Arrive>
          )}

          {practice && account.simulated === false && (
            <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
              {s("market.practiceOnlyLine")}
            </T>
          )}

          <Arrive index={4}>
            <MarketStats symbol={symbol} d={d} summary={summary} position={position} positionHidden={pHidden} />
          </Arrive>

          {/* where the numbers come from, kept on the page (CoinGecko attribution) */}
          <View testID="market-sources" style={{ gap: space[2], marginTop: space[5], paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.sand }}>
            <T step="small" tone={C.inkSoft}>
              {useLine ? s("market.chartLineWave") : s("market.chartLine")}
            </T>
            {!useLine && candles.data?.pool && (
              <T step="small" tone={C.inkSoft}>
                {s("market.pool", { dex: candles.data.pool.dex, pair: candles.data.pool.pair })}
              </T>
            )}
            {!useLine && !!candles.data?.attribution?.text && candles.data.attribution.text !== (d?.source.attribution || s("app.attribution")) && (
              <LinkButton label={candles.data.attribution.text} accessibilityRole="link" onPress={() => Linking.openURL(candles.data?.attribution?.url || "https://www.coingecko.com")} />
            )}
            <LinkButton
              label={d?.source.attribution || s("app.attribution")}
              accessibilityRole="link"
              onPress={() => Linking.openURL(d?.source.attribution_url || "https://www.coingecko.com")}
            />
            {d?.source.mode === "offline" && (
              <T step="small" tone={C.inkSoft}>
                {s("app.recorded")}
              </T>
            )}
          </View>
        </Animated.ScrollView>
      )}

      {/* the bar at the bottom */}
      {price !== null && !unknown && (
        <View style={{ flexDirection: "row", gap: space[3], paddingHorizontal: space[4], paddingTop: space[3], paddingBottom: insets.bottom + space[3], borderTopWidth: 1, borderTopColor: C.sand, backgroundColor: C.paper }}>
          {!signedIn ? (
            <Button big tone="hero" icon="wallet" label={s("ticket.signIn")} style={{ flex: 1 }} onPress={() => router.push("/welcome")} />
          ) : position ? (
            <>
              <Button big tone="quiet" icon="plus" label={s("btn.add")} onPress={() => order(toSide(position.side))} />
              <Button
                big
                tone="hero"
                label={close.closingId ? s("pos.closing") : s("btn.close")}
                style={{ flex: 1 }}
                onPress={() => !close.closingId && close.start(position.id)}
              />
            </>
          ) : (
            <>
              <Button big tone="crest" icon="long" label={s("ticket.sideLong")} style={{ flex: 1, flexBasis: 0, minWidth: 0 }} onPress={() => order("crest")} />
              <Button big tone="trough" icon="short" label={s("ticket.sideShort")} style={{ flex: 1, flexBasis: 0, minWidth: 0 }} onPress={() => order("trough")} />
            </>
          )}
        </View>
      )}

      {position && (
        <Sheet visible={sheet === "position"} title={s("pos.detailTitle", { market: waveName(symbol) })} onClose={closeSheet} testID="position-sheet">
          <View style={{ paddingBottom: space[4] }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: space[3] }}>
              <SideTag side={toSide(position.side)} amplitude={position.leverage} step="body" />
              <Pnl value={position.unrealized_pnl_usd} big hidden={hidden.pnl || position.hidden} />
            </View>
            <Figure label={s("ticket.margin")} value={position.collateral_usd !== null ? money(position.collateral_usd) : s("hide.hiddenLabel")} />
            <Figure label={s("ticket.entry")} value={priceText(symbol, position.entry_price)} />
            <Figure label={s("app.liquidationFirst")} value={position.liquidation_price !== null ? priceText(symbol, position.liquidation_price) : s("pos.notReported")} />
            {position.liquidation_distance_pct != null && <Figure label={s("pos.room")} value={s("pos.roomValue", { pct: pctFromPct(position.liquidation_distance_pct, 1) })} />}
            {reasoning && (
              <T step="small" style={{ fontStyle: "italic", marginTop: space[3] }}>
                {s("checkin.yourWords", { words: reasoning })}
              </T>
            )}
            <View style={{ marginTop: space[3] }}>
              <LinkButton
                label={position.has_thesis ? s("pos.plan") : s("pos.addPlan")}
                onPress={() => {
                  // one sheet at a time: iOS will not present the plan sheet while this one is still leaving
                  const mode = position.has_thesis ? "edit" : "new";
                  setSheet(null);
                  setTimeout(() => setPlan(mode), SHEET_LEAVE_MS);
                }}
              />
            </View>
          </View>
        </Sheet>
      )}

      {close.dialog}
      <AlertDetailSheet m={note} onClose={() => setNote(null)} />
      {plan && position && <ThesisSheet target={planTarget} mode={plan} onClose={closePlan} onSaved={planSaved} />}
    </View>
  );
}

const SEV_TONE: Record<string, string> = { high: C.trough, medium: C.hero, low: C.inkSoft };

/** The agent's latest note on this market, compact; a tap shows why it fired. */
function NoteCard({ m, onPress }: { m: AgentMessage; onPress: () => void }) {
  const when = new Date(m.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <PressableScale
      testID="market-agent-note"
      scaleTo={0.98}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${s("market.agentNote")}: ${m.title}. ${m.body}`}
      accessibilityHint={s("ev.open")}
      style={(st) => [{ padding: space[3], borderRadius: radius.lg, backgroundColor: st.pressed ? C.stone : C.sand, gap: space[1] } as ViewStyle, ring(st.focused)]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <Icon name="agent" size={14} color={C.hero} />
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: SEV_TONE[m.severity ?? "low"] ?? C.inkSoft }} accessible={false} />
        <T step="small" weight="medium" numberOfLines={1} style={{ flex: 1 }}>
          {m.title}
        </T>
        <T step="label" weight="regular" tone={C.inkSoft} figures>
          {when}
        </T>
      </View>
      <T step="small" tone={C.inkSoft} figures numberOfLines={2}>
        {m.body}
      </T>
    </PressableScale>
  );
}

/** The market screen's shape while the first answer loads: price, change, chart, pills. */
function MarketSkeleton({ chartH }: { chartH: number }) {
  return (
    <View style={{ paddingHorizontal: space[4], gap: space[3], paddingTop: space[2] }} accessibilityLabel={s("app.loading")}>
      <Skeleton width={200} height={52} />
      <Skeleton width={140} height={16} />
      <Skeleton width="100%" height={chartH} style={{ borderRadius: radius.lg, marginTop: space[2] }} />
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} width={44} height={36} round />
        ))}
      </View>
    </View>
  );
}
