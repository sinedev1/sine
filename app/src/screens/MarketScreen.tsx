/**
 * One market, on one phone screen: the big price and its 24 hour move, the
 * candle chart with small timeframe pills, your position here as one card, one
 * line about funding and a "More" row for everything else. Long and Short sit
 * in a bar at the bottom; with a position open the bar closes it.
 *
 * Rendering: the polls (price, candles, account) re-render this screen every
 * few seconds. The charts are memoized and get stable props (the position
 * object is memoized on its numbers, onScrub is a state setter), so a poll or
 * a tap in a sheet does not redraw a hundred-odd SVG nodes.
 *
 * Data: GET /markets/:symbol (price, funding, context), /markets/:symbol/history
 * (the line), /portfolio via AccountProvider (the position), and
 * /positions/:id/thesis for the plan's one line.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, ScrollView, useWindowDimensions, View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { rememberedInterval, rememberInterval, CANDLE_INTERVALS, useCandles, type Candle, type CandleInterval } from "../api/candles";
import { useHistory, useMarket, useMarkets } from "../api/hooks";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { ScreenHeader } from "../components/controls";
import { Sheet, useToast } from "../components/overlays";
import { Pnl, SideTag, toSide } from "../components/Positions";
import { Button, LinkButton, ring, T } from "../components/primitives";
import { ErrorState, StaleNote } from "../components/status";
import { ThesisSheet } from "../components/ThesisSheet";
import { Figure } from "../components/TradeDialogs";
import { CandleChart, IntervalPills } from "../components/CandleChart";
import { WaveChart, type StagePosition } from "../components/WaveChart";
import { money, pctFromPct, priceParts, priceText } from "../lib/format";
import { useNow } from "../lib/hooks";
import { Enter, FadeInView, FlashText, haptic, PressableScale, Skeleton } from "../lib/motion";
import { waveName } from "../lib/markets";
import { historySeries, placeholderSeries } from "../lib/series";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, font, radius, space, text } from "../theme/tokens";
import { useCloseFlow } from "../trading/useCloseFlow";

const compactUsd = (v: number) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : money(v));

export function MarketScreen({ symbol }: { symbol: string }) {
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
  const [sheet, setSheet] = useState<"more" | "position" | null>(null);
  const [plan, setPlan] = useState<"new" | "edit" | null>(null);
  const [chartW, setChartW] = useState(0);
  const close = useCloseFlow();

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
  const series = useMemo(() => {
    if (price === null) return [];
    if (real && real.points.length > 1) return historySeries(real.points, price);
    return placeholderSeries({
      symbol,
      timeframe,
      now,
      price,
      change24hPct: change,
      typicalDailyMovePct: d?.volatility.typical_daily_move_pct ?? summary?.typical_daily_move_pct ?? null,
    });
  }, [symbol, timeframe, now, price, d, summary, real, change]);
  const illustrative = !(real && real.points.length > 1);

  const rate = d?.funding?.rate_pct ?? summary?.funding_rate_pct ?? null;
  const pull =
    rate === null ? s("app.pullUnknown") : rate === 0 ? s("app.pullFlat") : s(rate > 0 ? "app.pullCrestPays" : "app.pullTroughPays", { rate: pctFromPct(Math.abs(rate), 3) });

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
          </View>
        }
      />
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
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[4] }}>
          {/* price, or the held candle */}
          <FlashText
            value={scrub ? null : price}
            accessibilityLabel={`${s("market.price")} ${priceText(symbol, scrub ? scrub.c : price)}`}
            numberOfLines={1}
            style={[text("displayXl", { size: 52, line: 1.15 }), { fontVariant: ["tabular-nums"], marginTop: space[1] }]}
          >
            {(scrub ? priceParts(symbol, scrub.c) : parts).whole}
            <T style={{ fontSize: 24, lineHeight: 60, fontFamily: font.medium, color: C.inkSoft, fontVariant: ["tabular-nums"] }}>{(scrub ? priceParts(symbol, scrub.c) : parts).fraction}</T>
          </FlashText>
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

          {/* chart: candles, or the wave line while candles are not served */}
          <View style={{ marginTop: space[3], height: chartH }} onLayout={(e) => setChartW(e.nativeEvent.layout.width)}>
            {chartW > 0 && !useLine && candleRows && candleRows.length > 1 ? (
              <FadeInView key={candles.data!.interval} style={{ opacity: switching ? 0.35 : 1 }}>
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
              </FadeInView>
            ) : chartW > 0 && !useLine && candles.loading ? (
              <Skeleton width="100%" height={chartH} style={{ borderRadius: radius.lg }} />
            ) : chartW > 0 && useLine && series.length > 1 ? (
              <WaveChart
                width={chartW}
                height={chartH}
                symbol={symbol}
                series={series}
                timeframe={timeframe}
                now={now}
                position={stagePosition}
                aria={`${waveName(symbol)}, ${priceText(symbol, price)}${illustrative ? ", illustrative" : ""}`}
              />
            ) : null}
          </View>
          <View style={{ marginTop: space[2] }}>
            <IntervalPills value={interval} onChange={pickInterval} />
          </View>

          {/* your position here */}
          {position && (
            <Enter>
            <PressableScale
              testID="position-card"
              haptic="selection"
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
            </Enter>
          )}

          {/* one line of context, then everything else behind More */}
          <PressableScale
            testID="more-row"
            haptic="selection"
            dim
            scaleTo={0.99}
            onPress={() => setSheet("more")}
            accessibilityRole="button"
            accessibilityLabel={s("market.more")}
            style={(st) => [{ marginTop: space[3], minHeight: 48, flexDirection: "row", alignItems: "center", gap: space[2] } as ViewStyle, ring(st.focused)]}
          >
            <T step="small" tone={C.inkSoft} figures numberOfLines={1} style={{ flex: 1 }}>
              {rate === null ? `${s("app.pull")}: ${s("app.pullUnknown")}` : rate === 0 ? s("market.pullFlat") : s(rate > 0 ? "market.pullCrest" : "market.pullTrough", { rate: pctFromPct(Math.abs(rate), 3) })}
            </T>
            <T step="small" weight="medium">
              {s("market.moreShort")}
            </T>
            <Icon name="chevron-right" size={18} color={C.inkSoft} />
          </PressableScale>
        </ScrollView>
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

      <Sheet visible={sheet === "more"} title={s("market.moreTitle", { market: waveName(symbol) })} onClose={closeSheet} testID="more-sheet">
        <View style={{ gap: space[2], paddingBottom: space[4] }}>
          <T step="body" weight="medium">
            {s("app.pullFirst")}
          </T>
          <T step="small" figures>
            {pull}
          </T>
          <T step="small" tone={C.inkSoft}>
            {s("app.tipPull")}
          </T>
        </View>
        {d?.volatility.move_24h.sentence && (
          <T step="small" figures style={{ paddingBottom: space[3] }}>
            {d.volatility.move_24h.sentence}
          </T>
        )}
        {d?.volatility.typical_daily_move_pct != null && <Figure label={s("market.typicalDay")} value={s("market.typicalDayValue", { pct: pctFromPct(d.volatility.typical_daily_move_pct, 1) })} />}
        {d?.open_interest?.usd != null && (
          <Figure
            label={s("market.openInterest")}
            value={
              compactUsd(d.open_interest.usd) +
              (d.open_interest.change_24h_pct != null
                ? ` · ${s("market.oiChange", { dir: d.open_interest.change_24h_pct >= 0 ? s("extra.rising") : s("extra.falling"), pct: pctFromPct(Math.abs(d.open_interest.change_24h_pct), 1) })}`
                : "")
            }
          />
        )}
        {d?.price.volume_24h_usd != null && <Figure label={s("market.volume")} value={compactUsd(d.price.volume_24h_usd)} />}
        <View style={{ gap: space[2], paddingTop: space[4] }}>
          <T step="body" weight="medium">
            {s("market.chartAbout")}
          </T>
          <T step="small" tone={C.inkSoft}>
            {useLine ? s("market.chartLineWave") : s("market.chartLine")}
          </T>
          {!useLine && candles.data?.pool && (
            <T step="small" tone={C.inkSoft}>
              {s("market.pool", { dex: candles.data.pool.dex, pair: candles.data.pool.pair })}
            </T>
          )}
          <LinkButton
            label={(!useLine && candles.data?.attribution?.text) || d?.source.attribution || s("app.attribution")}
            accessibilityRole="link"
            onPress={() => Linking.openURL((!useLine && candles.data?.attribution?.url) || d?.source.attribution_url || "https://www.coingecko.com")}
          />
          {d?.source.mode === "offline" && (
            <T step="small" tone={C.inkSoft}>
              {s("app.recorded")}
            </T>
          )}
        </View>
      </Sheet>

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
                  setSheet(null);
                  setPlan(position.has_thesis ? "edit" : "new");
                }}
              />
            </View>
          </View>
        </Sheet>
      )}

      {close.dialog}
      {plan && position && <ThesisSheet target={planTarget} mode={plan} onClose={closePlan} onSaved={planSaved} />}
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
