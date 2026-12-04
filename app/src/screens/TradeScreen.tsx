/**
 * The trade screen for one wave. On a phone it stacks: top bar, wave picker,
 * price stage, order ticket, then positions (the design's phone layout).
 *
 * Wired to the backend: GET /markets (picker) and GET /markets/:symbol (stage).
 * Not wired yet: order submission (opens the confirm dialog, then a "not
 * connected" toast) and positions (sample data from src/mock).
 */
import { useMemo, useRef, useState, type ComponentRef } from "react";
import { ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMarket, useMarkets } from "../api/hooks";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { money, parseAmount, priceText, sizeText } from "../lib/format";
import { useFirstView, useNow } from "../lib/hooks";
import { waveName } from "../lib/markets";
import { placeholderSeries, type TimeframeId } from "../lib/series";
import { quote, type Side } from "../lib/trading";
import { loadPositions, marginOf, SAMPLE_BALANCE, unrealizedPnl } from "../mock/positions";
import { ConfirmDialog, useToast } from "../components/overlays";
import { OrderTicket, type TicketValues } from "../components/OrderTicket";
import { Positions, type ClosedRow, type OpenRow, type PositionsTab } from "../components/Positions";
import { PriceStage, type StagePosition } from "../components/PriceStage";
import { Attribution, ErrorState, Loading, StaleNote } from "../components/status";
import { TopBar, type NavTarget } from "../components/TopBar";
import { WavePicker } from "../components/WavePicker";

const toSide = (s: "long" | "short"): Side => (s === "long" ? "crest" : "trough");

export function TradeScreen({ symbol }: { symbol: string }) {
  const insets = useSafeAreaInsets();
  const markets = useMarkets();
  const detail = useMarket(symbol);
  const firstView = useFirstView();
  const toast = useToast();
  const now = useNow(30_000);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15m");
  const [ticket, setTicket] = useState<TicketValues>({ side: "crest", amplitude: 5, margin: "" });
  const [showError, setShowError] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [tab, setTab] = useState<PositionsTab>("open");

  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef<Record<string, number>>({});
  const mark = (key: string) => (e: { nativeEvent: { layout: { y: number } } }) => {
    offsets.current[key] = e.nativeEvent.layout.y;
  };
  const goTo = (key: string) => scroll.current?.scrollTo({ y: Math.max(0, (offsets.current[key] ?? 0) - space[2]), animated: true });

  const list = markets.data?.markets ?? [];
  const summary = list.find((m) => m.symbol === symbol) ?? null;
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? summary?.price_usd ?? null;

  const prices = useMemo(() => {
    const out: Record<string, number> = {};
    for (const m of list) if (m.price_usd !== null) out[m.symbol] = m.price_usd;
    return out;
  }, [list]);

  // sample positions (src/mock), mapped into sine's words
  const sample = useMemo(() => (Object.keys(prices).length ? loadPositions(prices) : { open: [], closed: [] }), [prices]);
  const openRows: OpenRow[] = sample.open.map((p) => ({
    id: p.id,
    symbol: p.market,
    side: toSide(p.side),
    amplitude: p.leverage,
    margin: marginOf(p),
    entry: p.entry_price,
    liquidation: p.liq_price,
    pnl: unrealizedPnl(p, prices[p.market] ?? p.entry_price),
  }));
  const closedRows: ClosedRow[] = sample.closed.map((p) => ({
    id: p.id,
    symbol: p.market,
    side: toSide(p.side),
    amplitude: p.leverage,
    size: p.size,
    entry: p.entry_price,
    exit: p.exit_price ?? p.entry_price,
    pnl: p.realized_pnl_usd ?? 0,
    reason: p.close_reason ?? "closed",
  }));
  const newestHere = sample.open.filter((p) => p.market === symbol).sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  const stagePosition: StagePosition | null =
    newestHere && price !== null
      ? {
          side: toSide(newestHere.side),
          amplitude: newestHere.leverage,
          entry: newestHere.entry_price,
          liquidation: newestHere.liq_price,
          openedAt: Date.parse(newestHere.opened_at),
          pnl: unrealizedPnl(newestHere, price),
          sample: true,
        }
      : null;

  const series = useMemo(
    () =>
      price === null
        ? []
        : placeholderSeries({
            symbol,
            timeframe,
            now,
            price,
            change24hPct: d?.price.change_24h_pct ?? summary?.change_24h_pct ?? null,
            typicalDailyMovePct: d?.volatility.typical_daily_move_pct ?? summary?.typical_daily_move_pct ?? null,
          }),
    [symbol, timeframe, now, price, d, summary],
  );

  const select = (next: string) => {
    if (next !== symbol) router.setParams({ symbol: next });
  };

  const onNav = (to: NavTarget) => {
    if (to === "trade") scroll.current?.scrollTo({ y: 0, animated: true });
    if (to === "waves") goTo("picker");
    if (to === "positions") {
      setTab("open");
      goTo("positions");
    }
    if (to === "history") {
      setTab("history");
      goTo("positions");
    }
  };

  const submit = () => {
    if (price === null) return;
    const q = quote({ side: ticket.side, amplitude: ticket.amplitude, margin: parseAmount(ticket.margin), price, balance: SAMPLE_BALANCE });
    if (q.error) {
      setShowError(true);
      return;
    }
    setConfirming(true);
  };

  const failed = markets.error && !markets.data;
  const unknown = detail.error?.kind === "http" && detail.error.code === "unknown_market";
  const stale = !!markets.data && (!!markets.error || (!!detail.error && !unknown));
  const margin = parseAmount(ticket.margin);
  const q = price !== null ? quote({ side: ticket.side, amplitude: ticket.amplitude, margin, price, balance: SAMPLE_BALANCE }) : null;

  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      <TopBar balance={SAMPLE_BALANCE} onNav={onNav} />
      {stale && <StaleNote />}
      <ScrollView ref={scroll} testID="trade-scroll" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom }}>
        {markets.loading && !markets.data ? (
          <Loading />
        ) : failed ? (
          <ErrorState failure={markets.error} onRetry={() => (markets.refresh(), detail.refresh())} />
        ) : (
          <>
            <View onLayout={mark("picker")}>
              <WavePicker markets={list} selected={symbol} onSelect={select} now={now} />
            </View>

            {unknown ? (
              <ErrorState failure={null} title={s("app.errorUnknownMarket")} onRetry={() => select(list[0]?.symbol ?? "SOL")} />
            ) : price === null ? (
              detail.loading ? (
                <Loading line={s("app.loadingMarket", { market: waveName(symbol) })} />
              ) : (
                <ErrorState failure={detail.error} onRetry={detail.refresh} />
              )
            ) : (
              <>
                <PriceStage
                  symbol={symbol}
                  price={price}
                  change24hPct={d?.price.change_24h_pct ?? summary?.change_24h_pct ?? null}
                  moveSentence={d?.volatility.move_24h.sentence ?? null}
                  fundingRatePct={d?.funding?.rate_pct ?? summary?.funding_rate_pct ?? null}
                  firstView={firstView}
                  timeframe={timeframe}
                  onTimeframe={setTimeframe}
                  series={series}
                  illustrative
                  now={now}
                  position={stagePosition}
                />
                <View
                  onLayout={mark("ticket")}
                  style={{ paddingVertical: space[5], paddingHorizontal: space[4], borderTopWidth: 1, borderTopColor: C.ink }}
                >
                  <OrderTicket
                    symbol={symbol}
                    price={price}
                    balance={SAMPLE_BALANCE}
                    firstView={firstView}
                    showError={showError}
                    {...ticket}
                    onChange={(v) => {
                      setTicket((t) => ({ ...t, ...v }));
                      if (v.margin !== undefined) setShowError(false);
                    }}
                    onSubmit={submit}
                  />
                </View>
              </>
            )}

            <View onLayout={mark("positions")}>
              <Positions
                open={openRows}
                history={closedRows}
                tab={tab}
                onTab={setTab}
                sample
                onClose={() => toast({ text: s("app.notConnectedToast"), icon: "info", tone: "plain" })}
                onChooseWave={() => goTo("picker")}
                onSelectMarket={(m) => {
                  select(m);
                  scroll.current?.scrollTo({ y: 0, animated: true });
                }}
              />
            </View>
            <Attribution source={d?.source ?? markets.data?.source ?? null} />
          </>
        )}
      </ScrollView>

      {q && price !== null && (
        <ConfirmDialog
          visible={confirming}
          tone={ticket.side}
          icon={ticket.side}
          title={s("confirm.openTitle", { side: ticket.side, market: waveName(symbol) })}
          body={s("confirm.openBody", {
            size: sizeText(symbol, q.size),
            asset: symbol,
            x: ticket.amplitude,
            margin: money(Number.isFinite(margin) ? margin : 0),
            price: priceText(symbol, q.liquidation),
          })}
          note={s("app.notConnectedTitle")}
          confirmLabel={ticket.side === "crest" ? s("btn.openLong") : s("btn.openShort")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            toast({ text: s("app.notConnectedToast"), icon: ticket.side, tone: ticket.side });
          }}
        />
      )}
    </View>
  );
}
