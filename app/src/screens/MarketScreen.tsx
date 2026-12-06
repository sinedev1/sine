/**
 * One market, on one phone screen. The trader's own position comes before any
 * market commentary:
 * - the price (labelled with where it comes from) and its 24 hour change,
 *   always the same statistic;
 * - with a position open, a compact summary right under it: P&L, side and
 *   leverage, distance from liquidation with the liquidation price, and what
 *   changed since the trader last looked (SinceLastChecked; one quiet line
 *   when nothing material did);
 * - the chart, full width and about half the screen tall (a handle under it
 *   makes it taller or shorter), the range track and the interval and chart
 *   type under it (the change across the view, when moved, sits there too);
 * - with a position open, its details: entry, mark price, size, value,
 *   margin, liquidation, return on margin, and the plan (a written plan does
 *   not place orders) with where each of its conditions stands (PlanStatus),
 *   and at its foot the position's story, collapsed (StoryDisclosure; only
 *   when the backend tells one);
 * - then the Pulse (MarketPulse), the agent's latest note, how unusual today
 *   is, the Stats with funding (MarketStats) and the data attribution.
 * Long and Short sit in a bar at the bottom; with a position open the bar adds
 * to it or closes it.
 *
 * The chart (CandleChart) pans, pinches and scrubs on its own; pinching
 * changes the candle interval, which this screen loads and remembers. While
 * the chart holds a finger the page does not scroll and the back swipe is off.
 * Letting go after a hold selects that candle; "Ask about this move"
 * (AskChart) then sits under the chart until a tap clears it.
 *
 * Motion: the sections arrive one after another when the price first comes
 * in; while a new interval loads the old candles stay, dimmed; a hairline
 * fades in under the header on scroll.
 *
 * Rendering: the polls (price, candles, account) re-render this screen every
 * few seconds. The charts are memoized and get stable props (the position
 * object is memoized on its numbers, onScrub is a state setter), so a poll or
 * a tap in a sheet does not redraw a hundred-odd SVG nodes.
 *
 * Data: GET /markets/:symbol (price, funding, context), /markets/:symbol/history
 * (the line), /portfolio via AccountProvider (the position), the agent feed via
 * AgentFeedProvider, /positions/:id/thesis for the plan's one line, and
 * /markets/:symbol/pulse (api/pulse) while the screen is focused, and
 * /positions/:id/changes on focus with /positions/:id/seen on leaving
 * (api/positionChanges).
 * Without real price data the chart says so; it never draws a made-up line.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Linking, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { rememberedInterval, rememberInterval, CANDLE_INTERVALS, useCandles, type Candle, type CandleInterval } from "../api/candles";
import { useHistory, useMarket, useMarkets } from "../api/hooks";
import { pulseView, usePulse } from "../api/pulse";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { ListLabel, ScreenHeader } from "../components/controls";
import { TipTag, useToast } from "../components/overlays";
import { MarketStats } from "../components/MarketStats";
import { useAppFrame } from "../components/AppFrame";
import { MarketPulse } from "../components/MarketPulse";
import { AskChart } from "../components/AskChart";
import { PlanStatus } from "../components/PlanStatus";
import { StoryDisclosure } from "../components/DebriefStory";
import { SinceLastChecked, usePositionChanges } from "../components/SinceLastChecked";
import type { PlanCondition } from "../api/positionChanges";
import { Card, Surface } from "../components/surface";
import { LIQ_WARN_PCT, Pnl, SideTag, toSide } from "../components/Positions";
import { Button, LinkButton, Pill, ring, T } from "../components/primitives";
import { AlertDetailSheet } from "../components/chat/AlertDetail";
import { ErrorState, StaleNote } from "../components/status";
import { ThesisSheet } from "../components/ThesisSheet";
import { CandleChart, ChartHeightHandle, ChartToolbar, type ChartLevel, type ChartViewInfo } from "../components/CandleChart";
import { WaveChart, type StagePosition } from "../components/WaveChart";
import { money, pctFromPct, priceParts, priceText, sizeText } from "../lib/format";
import { useNow } from "../lib/hooks";
import { Arrive, haptic, PressableScale, ScrollHairline, SettleText, Skeleton, useScrollHairline } from "../lib/motion";
import { isPracticeOnly, waveName } from "../lib/markets";
import { historySeries } from "../lib/series";
import { defaultSpanFor, rangeForSpan, type RANGES } from "../lib/chartView";
import { nearLiquidation } from "../lib/positionFigures";
import { getItem, setItem } from "../lib/storage";
import { useAccount } from "../session/AccountProvider";
import { useAgentFeed } from "../session/AgentFeedProvider";
import type { AgentMessage, Position } from "../api/types";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, dockShadow, elevation, font, radius, space, text } from "../theme/tokens";
import { useCloseFlow } from "../trading/useCloseFlow";


/** The chart's height and look, kept across markets for this session (the height also across launches). */
let lastChartH: number | null = null;
let lastLine = false;
let storedHeightRead = false;
const CHART_H_KEY = "chartHeight";

/** `openPlan`: a position id; its plan sheet opens once that position is on screen (from the agent's "write a plan" action). */
export function MarketScreen({ symbol, openPlan = null }: { symbol: string; openPlan?: string | null }) {
  const insets = useSafeAreaInsets();
  const { height: winH } = useAppFrame();
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const markets = useMarkets();
  const detail = useMarket(symbol);
  const now = useNow(30_000);
  const [interval, setIntervalId] = useState<CandleInterval>(rememberedInterval);
  const pickInterval = useCallback((i: CandleInterval) => {
    rememberInterval(i);
    setIntervalId(i);
  }, []);
  // a range pill or the interval list sets the view; the zoom sets the interval on its own (autoInterval)
  const [viewRequest, setViewRequest] = useState<{ span: number; key: number } | null>(null);
  const [view, setView] = useState<ChartViewInfo | null>(null);
  const [line, setLine] = useState(lastLine);
  const [scrollLocked, setScrollLocked] = useState(false);
  const pickRange = useCallback(
    (r: (typeof RANGES)[number]) => {
      pickInterval(r.interval);
      setViewRequest((v) => ({ span: r.ms, key: (v?.key ?? 0) + 1 }));
    },
    [pickInterval],
  );
  const pickIntervalByHand = useCallback(
    (i: CandleInterval) => {
      pickInterval(i);
      setViewRequest((v) => ({ span: defaultSpanFor(i), key: (v?.key ?? 0) + 1 }));
    },
    [pickInterval],
  );
  const pickLine = useCallback((on: boolean) => {
    lastLine = on;
    setLine(on);
  }, []);
  const candles = useCandles(symbol, interval);
  // while a new timeframe loads, the old candles stay on screen, faded
  const candleRows = candles.data ? candles.data.candles : null;
  const switching = !!candles.data && candles.data.interval !== interval;
  const useLine = !!candles.data?.unavailable || (!!candles.error && !candles.data);
  // the wave line from /history is the fallback while the candles endpoint is missing
  const timeframe = CANDLE_INTERVALS.find((x) => x.id === interval)?.history ?? "1h";
  const history = useHistory(symbol, timeframe, useLine);
  const [scrub, setScrub] = useState<Candle | null>(null);
  // the candle selected on the chart (its open time, in the interval it was picked in), for "Ask about this move"
  const [picked, setPicked] = useState<{ t: number; interval: CandleInterval } | null>(null);
  const dataIv = candles.data?.interval ?? null;
  const onPick = useCallback((t: number | null) => setPicked(t === null || !dataIv ? null : { t, interval: dataIv }), [dataIv]);
  const clearPick = useCallback(() => setPicked(null), []);
  const [plan, setPlan] = useState<"new" | "edit" | null>(null);
  const [chartW, setChartW] = useState(0);
  const [note, setNote] = useState<AgentMessage | null>(null);
  const close = useCloseFlow();
  const { scrollProps, hairline } = useScrollHairline();
  const agentNote = useAgentFeed().latestFor(symbol);
  const pulse = usePulse(symbol);

  const signedIn = session.status === "signedIn";
  const summary = markets.data?.markets.find((m) => m.symbol === symbol) ?? null;
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? summary?.price_usd ?? null;
  const change = d?.price.change_24h_pct ?? summary?.change_24h_pct ?? null;
  const rising = (change ?? 0) >= 0;
  const position = account.open.find((p) => p.market === symbol) ?? null;
  const posId = position?.id ?? null;
  const changes = usePositionChanges(posId);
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
  // the plan's price levels for the chart: its target and the price lines that would prove it wrong
  const [planLevels, setPlanLevels] = useState<{ target: number | null; exits: number[] }>({ target: null, exits: [] });
  const planKey = position?.has_thesis ? position.id : null;
  useEffect(() => {
    setReasoning(null);
    setPlanLevels({ target: null, exits: [] });
    if (!planKey) return;
    let alive = true;
    api
      .thesis(planKey)
      .then((r) => {
        if (!alive) return;
        setReasoning(r.thesis?.reasoning ?? null);
        const exits = (r.thesis?.invalidations ?? [])
          .filter((x) => x.type === "price_level" && x.status === "active")
          .map((x) => Number(x.params.price))
          .filter((n) => Number.isFinite(n) && n > 0);
        const target = r.thesis?.target ?? null;
        setPlanLevels({ target: target !== null && Number.isFinite(target) && target > 0 ? target : null, exits });
      })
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
  // the Pulse card carries its own "Ask the agent" (with a ready question), so the plain chip steps aside while it shows
  const pulseShown = pulseView(pulse.data).kind !== "hide";
  const askChip = signedIn && !pulseShown;

  const unknown = detail.error?.kind === "http" && detail.error.code === "unknown_market";
  const stale = !!d && !!detail.error && !unknown;
  const parts = price !== null ? priceParts(symbol, price) : null;
  // the chart is the main thing here: about half the screen by default; the handle under it makes it taller or shorter
  const chartMin = 220;
  const chartMax = Math.round(Math.max(360, winH * 0.75));
  const chartDefault = Math.round(Math.min(560, Math.max(300, winH * 0.5)));
  const [chartHPicked, setChartHPicked] = useState<number | null>(lastChartH);
  useEffect(() => {
    if (storedHeightRead) return;
    storedHeightRead = true;
    getItem(CHART_H_KEY).then((v) => {
      const n = Number(v);
      if (v && Number.isFinite(n)) {
        lastChartH = n;
        setChartHPicked((cur) => cur ?? n);
      }
    });
  }, []);
  const chartH = Math.round(Math.min(chartMax, Math.max(chartMin, chartHPicked ?? chartDefault)));
  const saveChartH = useCallback((h: number) => {
    lastChartH = h;
    setItem(CHART_H_KEY, String(Math.round(h)));
  }, []);
  // entry, liquidation and plan lines on the chart (memoized on their numbers, so a poll does not redraw it)
  const chartLevels = useMemo<ChartLevel[]>(() => {
    if (!pSide) return [];
    const out: ChartLevel[] = [{ price: pEntry, label: s("chart.entry"), tag: s("chart.entryTag"), tone: C.ink, kind: "entry" }];
    if (pLiq !== null) out.push({ price: pLiq, label: s("chart.liquidation"), tag: s("chart.liqTag"), tone: C.trough, kind: "liq" });
    if (planLevels.target !== null) out.push({ price: planLevels.target, label: s("chart.target"), tag: s("chart.targetTag"), tone: C.crest, kind: "target" });
    for (const p of planLevels.exits) out.push({ price: p, label: s("chart.planExit"), tag: s("chart.planExitTag"), tone: C.hero, kind: "exit" });
    return out;
  }, [pSide, pEntry, pLiq, planLevels]);
  // the header always shows the 24 hour change; the change across the candles on screen, once the chart has been moved, sits by the range control
  const viewChange = view?.custom && view.change ? view.change : null;
  const warnPct = session.settings?.triggers.liq_distance.warn_pct ?? LIQ_WARN_PCT;
  const near = position ? nearLiquidation(position.liquidation_distance_pct, warnPct) : false;
  const range = view ? rangeForSpan(view.span) : null;
  const order = (side: "crest" | "trough") => router.push({ pathname: "/order/[symbol]", params: { symbol, side: side === "crest" ? "long" : "short" } });
  const closePlan = useCallback(() => setPlan(null), []);
  const refreshAccount = account.refresh;
  const planSaved = useCallback(() => {
    refreshAccount();
    haptic.success();
    toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
  }, [refreshAccount, toast]);
  // the selection holds only while its interval's candles are the ones on screen
  const pickedCandle =
    picked && candles.data && candles.data.interval === picked.interval && candleRows ? (candleRows.find((c) => c.t === picked.t) ?? null) : null;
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
        <Animated.ScrollView {...scrollProps} scrollEnabled={!scrollLocked} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[7] }}>
          {/* price, or the held candle; kept compact so the chart can be the main thing */}
          <Arrive>
          <T testID="price-label" step="label" weight="regular" tone={C.inkSoft}>
            {s("market.priceLabel")}
          </T>
          <SettleText
            value={scrub ? null : price}
            accessibilityLabel={`${s("market.priceLabel")} ${priceText(symbol, scrub ? scrub.c : price)}`}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            style={[text("displayXl", { size: 40, line: 1.15 }), { fontVariant: ["tabular-nums"] }]}
          >
            {(scrub ? priceParts(symbol, scrub.c) : parts).whole}
            <T style={{ fontSize: 20, lineHeight: 46, fontFamily: font.medium, color: C.inkSoft, fontVariant: ["tabular-nums"] }}>{(scrub ? priceParts(symbol, scrub.c) : parts).fraction}</T>
          </SettleText>
          {scrub ? (
            // the held candle's time is on the chart and its close is the big price: here only open, high and low
            <T step="small" tone={C.inkSoft} figures>
              {`O ${priceText(symbol, scrub.o)}  H ${priceText(symbol, scrub.h)}  L ${priceText(symbol, scrub.l)}`}
            </T>
          ) : change !== null ? (
            // always the 24 hour change: the same statistic whatever the chart shows
            <View testID="change-24h" style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
              <Icon name={rising ? "arrow-up" : "arrow-down"} size={16} color={rising ? C.crest : C.trough} />
              <T step="small" weight="medium" tone={rising ? C.crest : C.trough} figures>
                {rising ? s("extra.rising") : s("extra.falling")} {pctFromPct(Math.abs(change))}
              </T>
              <T step="small" tone={C.inkSoft} figures>
                {s("market.h24")}
              </T>
            </View>
          ) : null}
          </Arrive>

          {/* your position, before anything else on the page: P&L, side and leverage, how far liquidation is */}
          {position && (
            <Arrive index={1}>
              <PositionSummary symbol={symbol} position={position} hidden={pHidden} near={near}>
                <SinceLastChecked data={changes} hidden={pHidden} now={now} />
              </PositionSummary>
            </Arrive>
          )}

          {/* chart: candles, or the line from /history while candles are not served; real data only. Full width. */}
          <Arrive index={position ? 2 : 1}>
          <View style={{ marginTop: space[3], marginHorizontal: -space[4], height: chartH }} onLayout={(e) => setChartW(e.nativeEvent.layout.width)}>
            {chartW > 0 && candlesReady && candleRows ? (
              // while a new interval loads the old candles stay, dimmed, in the same stretch of time
              <CandleChart
                width={chartW}
                height={chartH}
                symbol={symbol}
                candles={candleRows}
                dataInterval={candles.data!.interval}
                interval={interval}
                stale={switching}
                price={price}
                rising={rising}
                levels={chartLevels}
                line={line}
                viewRequest={viewRequest}
                picked={pickedCandle ? pickedCandle.t : null}
                onPick={onPick}
                onScrub={setScrub}
                onAutoInterval={pickInterval}
                onView={setView}
                onLock={setScrollLocked}
                aria={candleAria}
              />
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
          {pickedCandle && picked && signedIn && candlesReady && (
            <AskChart symbol={symbol} candle={pickedCandle} interval={picked.interval} positionId={posId} onClose={clearPick} />
          )}
          <ChartHeightHandle height={chartH} min={chartMin} max={chartMax} onChange={setChartHPicked} onDone={saveChartH} onLock={setScrollLocked} />
          <ChartToolbar interval={interval} range={range} line={line} viewChange={viewChange} onRange={pickRange} onInterval={pickIntervalByHand} onLine={pickLine} />
          </Arrive>

          {/* your position's details and your plan */}
          {position && (
            <Arrive index={3}>
              <PositionDetails
                symbol={symbol}
                position={position}
                hidden={pHidden}
                reasoning={reasoning}
                conditions={changes?.plan ?? null}
                onPlan={() => setPlan(position.has_thesis ? "edit" : "new")}
                story={<StoryDisclosure positionId={position.id} hidden={pHidden} />}
              />
            </Arrive>
          )}

          {practice && account.simulated === false && (
            <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
              {s("market.practiceOnlyLine")}
            </T>
          )}

          {/* what other traders are doing here: top traders, order flow, the book (hidden on an older backend) */}
          {!pulse.unavailable && (pulse.loading || pulseShown) && (
            <Arrive index={4} style={{ marginTop: space[5] }}>
              <MarketPulse
                symbol={symbol}
                pulse={pulse.data}
                loading={pulse.loading}
                signedIn={signedIn}
                side={position ? (toSide(position.side) === "crest" ? "long" : "short") : null}
                entry={position?.entry_price ?? null}
              />
            </Arrive>
          )}

          {/* the agent here: its latest note on this market, how unusual today is, and a way to ask */}
          {(move24h || agentNote || askChip) && (
            <Arrive index={4} style={{ marginTop: space[4], gap: space[3] }}>
              {agentNote && <NoteCard m={agentNote} onPress={() => setNote(agentNote)} />}
              {move24h && (
                <T testID="move-24h" step="small" tone={C.inkSoft} figures>
                  {move24h}
                </T>
              )}
              {askChip && (
                <View style={{ flexDirection: "row" }}>
                  <Pill
                    variant="small"
                    icon="agent"
                    label={s("market.askAgent")}
                    accessibilityLabel={s("market.askAgentLabel", { market: waveName(symbol) })}
                    onPress={() => router.navigate({ pathname: "/agent", params: { market: symbol, ask: String(Date.now()), q: "" } })}
                  />
                </View>
              )}
            </Arrive>
          )}

          <Arrive index={5}>
            <MarketStats symbol={symbol} d={d} summary={summary} position={position} positionHidden={pHidden} />
          </Arrive>

          {/* where the numbers come from, kept on the page (CoinGecko attribution) */}
          <View testID="market-sources" style={{ gap: space[2], marginTop: space[5], paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.sand }}>
            {useLine && (
              <T step="small" tone={C.inkSoft}>
                {s("market.chartLineWave")}
              </T>
            )}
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
        // docked like the tab bar: a shell bar whose shadow falls upward onto the page
        // the home indicator's own inset is room enough below the buttons
        <View style={{ flexDirection: "row", gap: space[3], paddingHorizontal: space[4], paddingTop: space[3], paddingBottom: Math.max(insets.bottom, space[3]), backgroundColor: C.shell, ...dockShadow }}>
          {!signedIn ? (
            <Button big tone="hero" icon="wallet" label={s("ticket.signIn")} style={{ flex: 1 }} onPress={() => router.push("/welcome")} />
          ) : position ? (
            <>
              {/* two equal buttons of one height; the labels say exactly what each does */}
              <Button tone="quiet" label={s("btn.addToPosition")} style={BAR_BUTTON} onPress={() => order(toSide(position.side))} />
              <Button
                tone="hero"
                label={close.closingId ? s("pos.closing") : s("btn.close")}
                style={BAR_BUTTON}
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

      {close.dialog}
      <AlertDetailSheet m={note} onClose={() => setNote(null)} />
      {plan && position && <ThesisSheet target={planTarget} mode={plan} onClose={closePlan} onSaved={planSaved} />}
    </View>
  );
}

const SEV_TONE: Record<string, string> = { high: C.trough, medium: C.hero, low: C.inkSoft };

/** The bottom bar's two buttons: equal widths, one height, centred labels. */
const BAR_BUTTON: ViewStyle = { flex: 1, flexBasis: 0, minWidth: 0, minHeight: 56, alignSelf: "stretch", paddingHorizontal: space[3] };

/**
 * The agent's latest note on this market. It shows in full (it wraps, never
 * cut short) and its time reads as when it was seen: its numbers are from
 * then, not now. A tap shows why it fired.
 */
function NoteCard({ m, onPress }: { m: AgentMessage; onPress: () => void }) {
  const when = new Date(m.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const seen = s("market.noteSeen", { when });
  return (
    <PressableScale
      testID="market-agent-note"
      scaleTo={0.98}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${s("market.agentNote")}: ${m.title}. ${m.body}. ${seen}`}
      accessibilityHint={s("ev.open")}
      lift={elevation.raised}
      style={(st) => [{ padding: space[4], borderRadius: radius.lg, backgroundColor: C.shell, gap: space[1] } as ViewStyle, ring(st.focused)]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <Icon name="agent" size={14} color={C.hero} />
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: SEV_TONE[m.severity ?? "low"] ?? C.inkSoft }} accessible={false} />
        <T step="small" weight="medium" style={{ flex: 1 }}>
          {m.title}
        </T>
      </View>
      <T step="small" tone={C.inkSoft} figures>
        {m.body}
      </T>
      <T step="label" weight="regular" tone={C.inkSoft} figures>
        {seen}
      </T>
    </PressableScale>
  );
}

/** A return on margin with its sign: +5.1%, −5.1% (the typographic minus). */
const signedPct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${pctFromPct(Math.abs(v), 1)}`;

/**
 * The position at a glance, right under the price: P&L (labelled), side and
 * leverage, and how far liquidation is with its price. Near the trader's own
 * warning distance the liquidation line and the card's edge turn red.
 */
function PositionSummary({ symbol, position, hidden, near, children }: { symbol: string; position: Position; hidden: boolean; near: boolean; children?: ReactNode }) {
  const dist = position.liquidation_distance_pct;
  const liq = position.liquidation_price;
  const liqLine =
    dist != null && liq !== null
      ? s("pos.fromLineAt", { pct: pctFromPct(dist, 1), price: priceText(symbol, liq) })
      : dist != null
        ? s("pos.fromLine", { pct: pctFromPct(dist, 1) })
        : liq !== null
          ? `${s("app.liquidationFirst")} ${priceText(symbol, liq)}`
          : null;
  return (
    <Surface
      testID="position-summary"
      style={{ marginTop: space[3], padding: space[4], gap: space[2], borderWidth: 1, borderColor: near ? C.trough : "transparent" }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
        <View style={{ gap: space[1], flexShrink: 1 }}>
          <T step="label" weight="regular" tone={C.inkSoft}>
            {s("pos.pnlLabel")}
          </T>
          <Pnl value={position.unrealized_pnl_usd} hidden={hidden} />
        </View>
        <SideTag side={toSide(position.side)} amplitude={position.leverage} step="body" />
      </View>
      {liqLine && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
          {near && <Icon name="info" size={16} color={C.trough} />}
          <T testID="summary-liq" step="small" tone={near ? C.trough : C.inkSoft} weight={near ? "medium" : "regular"} figures style={{ flexShrink: 1 }}>
            {liqLine}
          </T>
        </View>
      )}
      {children}
    </Surface>
  );
}

function DetailRow({ label, value, tone, first }: { label: string; value: string; tone?: string; first?: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: space[4], paddingVertical: space[3], borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}
    >
      <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
        {label}
      </T>
      <T step="small" weight="medium" tone={tone} figures>
        {value}
      </T>
    </View>
  );
}

/**
 * The position's figures, each only when the API sends it (money hidden by
 * the trader's setting reads "Hidden"), then the plan: the trader's own words
 * or a row to add one, and a plain note that a plan places no orders.
 */
function PositionDetails({
  symbol,
  position,
  hidden,
  reasoning,
  conditions,
  onPlan,
  story,
}: {
  symbol: string;
  position: Position;
  hidden: boolean;
  reasoning: string | null;
  /** where each of the plan's conditions stands (null or empty: not shown) */
  conditions: PlanCondition[] | null;
  onPlan: () => void;
  /** the position's story, collapsed, at the foot of the card (renders nothing without one) */
  story?: ReactNode;
}) {
  const hiddenLabel = s("hide.hiddenLabel");
  const usd = (v: number | null) => (hidden || v === null ? (hidden || position.hidden ? hiddenLabel : null) : money(v));
  const rows: { key: string; label: string; value: string; tone?: string }[] = [];
  const add = (key: string, label: string, value: string | null, tone?: string) => {
    if (value !== null) rows.push({ key, label, value, tone });
  };
  add("entry", s("ticket.entry"), priceText(symbol, position.entry_price));
  add("mark", position.simulated ? s("pos.markPractice") : s("pos.markLive"), position.mark_price !== null ? priceText(symbol, position.mark_price) : null);
  add("size", s("pos.size"), `${sizeText(symbol, Math.abs(position.size))} ${symbol}`);
  add("value", s("pos.value"), usd(position.notional_usd));
  add("margin", s("ticket.margin"), usd(position.collateral_usd));
  // a known liquidation price is already in the summary at the top ("48.7% from liquidation at $31.53")
  if (position.liquidation_price === null) add("liq", s("app.liquidationFirst"), s("pos.notReported"));
  const rom = position.unrealized_pnl_pct;
  add("rom", s("pos.returnOnMargin"), hidden || position.hidden ? hiddenLabel : rom !== null ? signedPct(rom) : null, !hidden && rom !== null ? (rom >= 0 ? C.crest : C.trough) : undefined);

  return (
    <View testID="position-details">
      <ListLabel label={s("pos.detailsTitle")} />
      <Card>
        {rows.map((r, i) => (
          <DetailRow key={r.key} first={i === 0} label={r.label} value={r.value} tone={r.tone} />
        ))}
        {/* the plan: the trader's own words, or a way to write one */}
        <PressableScale
          testID="position-plan"
          scaleTo={0.98}
          onPress={onPlan}
          accessibilityRole="button"
          accessibilityLabel={reasoning ? `${s("pos.plan")}: ${reasoning}` : s("pos.addPlan")}
          style={(st) => [{ paddingVertical: space[3], borderTopWidth: 1, borderTopColor: C.sand, gap: space[1] } as ViewStyle, ring(st.focused)]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
            <Icon name="plan" size={16} color={C.hero} />
            <T step="small" weight="medium" tone={C.hero} style={{ flex: 1 }}>
              {position.has_thesis ? s("pos.plan") : s("pos.addPlan")}
            </T>
            <Icon name="chevron-right" size={16} color={C.inkSoft} />
          </View>
          {reasoning && (
            <T step="small" style={{ fontStyle: "italic" }}>
              “{reasoning}”
            </T>
          )}
          <PlanStatus plan={position.has_thesis ? conditions : null} />
          <T step="label" weight="regular" tone={C.inkSoft}>
            {s("pos.planNote")}
          </T>
        </PressableScale>
        {story}
      </Card>
    </View>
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
