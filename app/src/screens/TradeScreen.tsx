/**
 * The trade screen for one wave. On a phone it stacks: top bar, wave picker,
 * price stage, order ticket, then positions (the design's phone layout).
 *
 * Data: GET /markets (picker), /markets/:symbol (stage), /markets/:symbol/history
 * (the line), /orders/quote (ticket figures, debounced), /portfolio and
 * /positions?status=closed (positions, history and balance, via AccountProvider).
 *
 * Opening: Ride -> POST /orders/build -> the confirm dialog shows the backend's
 * exact figures -> the user's tap on confirm -> paper: POST /tx/confirm; live:
 * Phantom signs, the app sends, POST /tx/confirm polls -> optional thesis sheet.
 * Closing: POST /positions/:id/close/build and the check-in in parallel; the
 * check-in never holds the close back.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { useHistory, useMarket, useMarkets, useSparklines } from "../api/hooks";
import type { BuildResponse, CloseBuildResponse, CloseCheckin, OrderRequest, Position } from "../api/types";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { money, parseAmount, pctFromPct, priceText, sizeText } from "../lib/format";
import { useFirstView, useNow } from "../lib/hooks";
import { waveName } from "../lib/markets";
import { historySeries, placeholderSeries, type TimeframeId } from "../lib/series";
import { quote as localQuote, type Side } from "../lib/trading";
import { loadPositions, marginOf, unrealizedPnl } from "../mock/positions";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { canExecute, execute, isLive, type Stage } from "../trading/execute";
import { codeOf, tradeMessage } from "../trading/messages";
import { useQuote } from "../trading/useQuote";
import { CheckinCard } from "../components/AgentCards";
import { ConfirmDialog, useToast } from "../components/overlays";
import { OrderTicket, type TicketValues } from "../components/OrderTicket";
import { Positions, type ClosedRow, type OpenRow, type PositionsTab } from "../components/Positions";
import { PriceStage, type StagePosition } from "../components/PriceStage";
import { LinkButton, T } from "../components/primitives";
import { Attribution, ErrorState, Loading, StaleNote } from "../components/status";
import { ThesisSheet, type PlanTarget } from "../components/ThesisSheet";
import { TopBar, type NavTarget } from "../components/TopBar";
import { WavePicker } from "../components/WavePicker";

const toSide = (x: "long" | "short"): Side => (x === "long" ? "crest" : "trough");
const toOrderSide = (x: Side) => (x === "crest" ? "long" : "short");

const STAGE_LABEL: Record<Stage, Parameters<typeof s>[0]> = {
  confirming: "stage.confirming",
  signing: "stage.signing",
  sending: "stage.sending",
  settling: "stage.settling",
};

type OpenFlow = { req: OrderRequest; build: BuildResponse | null; stage: Stage | null; error: string | null; errorCode: string | null };
type CloseFlow = {
  position: Position;
  build: CloseBuildResponse | null;
  checkin: CloseCheckin | null;
  checkinDismissed: boolean;
  stage: Stage | null;
  error: string | null;
};

/** The chain sender, loaded only for a live transaction. */
const liveSend = async (signed: Uint8Array) => (await import("../wallet/chain")).sendSignedTransaction(signed);

export function TradeScreen({ symbol }: { symbol: string }) {
  const insets = useSafeAreaInsets();
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const markets = useMarkets();
  const detail = useMarket(symbol);
  const firstView = useFirstView();
  const toast = useToast();
  const now = useNow(30_000);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15m");
  const history = useHistory(symbol, timeframe);
  const [ticket, setTicket] = useState<TicketValues>({ side: "crest", amplitude: 5, margin: "" });
  const [showError, setShowError] = useState(false);
  const [tab, setTab] = useState<PositionsTab>("open");
  const [openFlow, setOpenFlow] = useState<OpenFlow | null>(null);
  const [closeFlow, setCloseFlow] = useState<CloseFlow | null>(null);
  const [plan, setPlan] = useState<{ target: PlanTarget; mode: "new" | "edit" } | null>(null);
  const flowSeq = useRef(0);

  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef<Record<string, number>>({});
  const mark = (key: string) => (e: { nativeEvent: { layout: { y: number } } }) => {
    offsets.current[key] = e.nativeEvent.layout.y;
  };
  const goTo = (key: string) => scroll.current?.scrollTo({ y: Math.max(0, (offsets.current[key] ?? 0) - space[2]), animated: true });

  const signedIn = session.status === "signedIn";
  const list = useMemo(() => markets.data?.markets ?? [], [markets.data]);
  const sparks = useSparklines(useMemo(() => list.map((m) => m.symbol), [list]));
  const summary = list.find((m) => m.symbol === symbol) ?? null;
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? summary?.price_usd ?? null;
  const free = account.portfolio.data?.account.cash_balance_usd ?? null;
  const balanceHidden = hidden.balances || (!!account.portfolio.data?.hidden && free === null);

  /* ---------------------------------------------------------------- positions */

  // Offline fallback only: when sine cannot be reached at all, sample rows (marked Sample).
  const offline = signedIn && !account.portfolio.data && account.portfolio.error?.kind === "network";
  const prices = useMemo(() => {
    const out: Record<string, number> = {};
    for (const m of list) if (m.price_usd !== null) out[m.symbol] = m.price_usd;
    return out;
  }, [list]);

  let openRows: OpenRow[];
  let closedRows: ClosedRow[];
  if (offline) {
    const sample = loadPositions(prices);
    openRows = sample.open.map((p) => ({
      id: p.id,
      symbol: p.market,
      side: toSide(p.side),
      amplitude: p.leverage,
      margin: marginOf(p),
      entry: p.entry_price,
      liquidation: p.liq_price,
      pnl: unrealizedPnl(p, prices[p.market] ?? p.entry_price),
    }));
    closedRows = sample.closed.map((p) => ({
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
  } else {
    openRows = account.open.map((p) => ({
      id: p.id,
      symbol: p.market,
      side: toSide(p.side),
      amplitude: p.leverage,
      margin: p.collateral_usd,
      entry: p.entry_price,
      liquidation: p.liquidation_price,
      pnl: p.unrealized_pnl_usd,
      hidden: !!p.hidden,
      liqDistancePct: p.liquidation_distance_pct,
      hasPlan: p.has_thesis,
    }));
    closedRows = account.history.map((p) => ({
      id: p.id,
      symbol: p.market,
      side: toSide(p.side),
      amplitude: p.leverage,
      size: p.size,
      entry: p.entry_price,
      exit: p.close_price,
      pnl: p.realized_pnl_usd,
      hidden: !!p.hidden,
      reason: p.close_reason === "liquidation" || p.status === "liquidated" ? "liquidated" : "closed",
    }));
  }

  const newestHere = offline ? null : (account.open.find((p) => p.market === symbol) ?? null);
  const stagePosition: StagePosition | null =
    newestHere && price !== null
      ? {
          side: toSide(newestHere.side),
          amplitude: newestHere.leverage,
          entry: newestHere.entry_price,
          liquidation: newestHere.liquidation_price,
          openedAt: newestHere.opened_at ? Date.parse(newestHere.opened_at) : now,
          pnl: newestHere.unrealized_pnl_usd,
          pnlHidden: hidden.pnl || !!newestHere.hidden,
        }
      : null;

  /* ---------------------------------------------------------------- the line */

  const real = history.data && history.data.symbol === symbol && history.data.window === timeframe ? history.data : null;
  const series = useMemo(() => {
    if (price === null) return [];
    if (real && real.points.length > 1) return historySeries(real.points, price);
    return placeholderSeries({
      symbol,
      timeframe,
      now,
      price,
      change24hPct: d?.price.change_24h_pct ?? summary?.change_24h_pct ?? null,
      typicalDailyMovePct: d?.volatility.typical_daily_move_pct ?? summary?.typical_daily_move_pct ?? null,
    });
  }, [symbol, timeframe, now, price, d, summary, real]);
  const illustrative = !(real && real.points.length > 1);

  /* ---------------------------------------------------------------- the quote */

  const margin = parseAmount(ticket.margin);
  const q = useQuote({ market: symbol, side: toOrderSide(ticket.side), collateral: margin, leverage: ticket.amplitude, enabled: signedIn && price !== null });
  // a refused quote (size cap, leverage) is shown; a dropped connection falls back to the local estimate quietly
  const quoteRefused = q.error && codeOf(q.error) ? tradeMessage(q.error) : null;

  /* ---------------------------------------------------------------- navigation */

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

  /* ---------------------------------------------------------------- open */

  const buildOpen = useCallback((req: OrderRequest) => {
    const mine = ++flowSeq.current;
    setOpenFlow({ req, build: null, stage: null, error: null, errorCode: null });
    api
      .buildOrder(req)
      .then((b) => mine === flowSeq.current && setOpenFlow((f) => (f ? { ...f, build: b } : f)))
      .catch((e) => mine === flowSeq.current && setOpenFlow((f) => (f ? { ...f, error: tradeMessage(e), errorCode: codeOf(e) } : f)));
  }, []);

  const submit = () => {
    if (price === null) return;
    const lq = localQuote({ side: ticket.side, amplitude: ticket.amplitude, margin, price, balance: free ?? Number.POSITIVE_INFINITY });
    if (lq.error || quoteRefused) {
      setShowError(true);
      return;
    }
    buildOpen({ market: symbol, side: toOrderSide(ticket.side), collateral_usd: margin, leverage: ticket.amplitude });
  };

  const confirmOpen = async () => {
    const f = openFlow;
    if (!f?.build) return;
    const mine = flowSeq.current;
    try {
      const r = await execute(f.build, session.wallet, {
        onStage: (stage) => mine === flowSeq.current && setOpenFlow((x) => (x ? { ...x, stage, error: null } : x)),
        send: isLive(f.build.transaction) ? liveSend : undefined,
      });
      if (mine !== flowSeq.current) return;
      setOpenFlow(null);
      setTicket((t) => ({ ...t, margin: "" }));
      setShowError(false);
      account.refresh();
      toast({ text: s("toast.opened", { side: ticket.side, market: waveName(symbol) }), icon: ticket.side, tone: ticket.side });
      const pos = r.position;
      if (pos && pos.status === "open" && !pos.has_thesis && (r.kind === "open" || r.kind === "add")) {
        setPlan({ target: { id: pos.id, market: pos.market, side: pos.side, entry_price: pos.entry_price }, mode: "new" });
      }
    } catch (e) {
      if (mine !== flowSeq.current) return;
      const code = codeOf(e);
      if (code === "expired") {
        // the blockhash ran out before signing: build again for fresh figures
        buildOpen(f.req);
        setOpenFlow((x) => (x ? { ...x, error: s("trade.err.rebuilt") } : x));
        return;
      }
      setOpenFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e), errorCode: code } : x));
      if (code === "still_pending") account.refresh();
    }
  };

  /* ---------------------------------------------------------------- close */

  const startClose = (id: string) => {
    const position = account.open.find((p) => p.id === id);
    if (!position) {
      toast({ text: s("trade.err.offlineClose"), icon: "info", tone: "plain" });
      return;
    }
    const mine = ++flowSeq.current;
    setCloseFlow({ position, build: null, checkin: null, checkinDismissed: false, stage: null, error: null });
    // both in parallel; the dialog never waits for the check-in
    api
      .buildClose(id)
      .then((b) => mine === flowSeq.current && setCloseFlow((f) => (f ? { ...f, build: b } : f)))
      .catch((e) => mine === flowSeq.current && setCloseFlow((f) => (f ? { ...f, error: tradeMessage(e) } : f)));
    if (session.settings?.agent_enabled !== false && session.settings?.checkins_enabled !== false) {
      api
        .closeCheckin(id, session.revealed)
        .then((c) => mine === flowSeq.current && c.show && setCloseFlow((f) => (f && !f.stage ? { ...f, checkin: c } : f)))
        .catch(() => {});
    }
  };

  const confirmClose = async () => {
    const f = closeFlow;
    if (!f?.build) return;
    const mine = flowSeq.current;
    try {
      const r = await execute(f.build, session.wallet, {
        onStage: (stage) => mine === flowSeq.current && setCloseFlow((x) => (x ? { ...x, stage, error: null } : x)),
        send: isLive(f.build.transaction) ? liveSend : undefined,
      });
      if (mine !== flowSeq.current) return;
      setCloseFlow(null);
      account.refresh();
      const pnl = r.realized_pnl_usd;
      toast({
        text: pnl === null || hidden.pnl ? s("toast.closedPlain") : s("toast.closed", { pnl: pnl >= 0 ? s("pos.pnlUp", { amount: money(pnl) }) : s("pos.pnlDown", { amount: money(-pnl) }) }),
        icon: "check",
        tone: "plain",
      });
    } catch (e) {
      if (mine !== flowSeq.current) return;
      if (codeOf(e) === "expired") {
        startClose(f.position.id);
        setCloseFlow((x) => (x ? { ...x, error: s("trade.err.rebuilt") } : x));
        return;
      }
      setCloseFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e) } : x));
    }
  };

  // signed out mid-flow: drop any open dialog
  useEffect(() => {
    if (!signedIn) {
      setOpenFlow(null);
      setCloseFlow(null);
      setPlan(null);
    }
  }, [signedIn]);

  /* ---------------------------------------------------------------- render */

  const failed = markets.error && !markets.data;
  const unknown = detail.error?.kind === "http" && detail.error.code === "unknown_market";
  const stale = !!markets.data && (!!markets.error || (!!detail.error && !unknown));

  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      <TopBar onNav={onNav} />
      {stale && <StaleNote />}
      <ScrollView ref={scroll} testID="trade-scroll" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom }}>
        {markets.loading && !markets.data ? (
          <Loading />
        ) : failed ? (
          <ErrorState failure={markets.error} onRetry={() => (markets.refresh(), detail.refresh())} />
        ) : (
          <>
            <View onLayout={mark("picker")}>
              <WavePicker markets={list} selected={symbol} onSelect={select} now={now} sparks={sparks.data} />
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
                  illustrative={illustrative}
                  seriesNote={real?.coarser_than_requested ? real.note : null}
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
                    balance={signedIn ? free : null}
                    balanceHidden={balanceHidden}
                    serverQuote={q.quote}
                    quoteLoading={q.loading}
                    serverError={quoteRefused}
                    signedIn={signedIn}
                    onSignIn={() => router.push("/welcome")}
                    busy={!!openFlow && !openFlow.build && !openFlow.error}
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
              {signedIn ? (
                <Positions
                  open={openRows}
                  history={closedRows}
                  tab={tab}
                  onTab={setTab}
                  sample={offline}
                  hidePnl={hidden.pnl}
                  closingId={closeFlow?.position.id ?? null}
                  onClose={startClose}
                  onPlan={
                    offline
                      ? undefined
                      : (id) => {
                          const p = account.open.find((x) => x.id === id);
                          if (p) setPlan({ target: { id: p.id, market: p.market, side: p.side, entry_price: p.entry_price }, mode: p.has_thesis ? "edit" : "new" });
                        }
                  }
                  onChooseWave={() => goTo("picker")}
                  onSelectMarket={(m) => {
                    select(m);
                    scroll.current?.scrollTo({ y: 0, animated: true });
                  }}
                />
              ) : (
                <View style={{ paddingTop: space[7], paddingBottom: space[7], paddingHorizontal: space[4], gap: space[2], borderTopWidth: 1, borderTopColor: C.ink }}>
                  <T step="subtitle" weight="regular" tone={C.inkSoft}>
                    {s("pos.signedOut")}
                  </T>
                  <LinkButton label={s("acct.signIn")} onPress={() => router.push("/welcome")} />
                </View>
              )}
            </View>
            <Attribution source={d?.source ?? markets.data?.source ?? null} />
          </>
        )}
      </ScrollView>

      {openFlow && <OpenDialog flow={openFlow} symbol={symbol} side={ticket.side} wallet={session.wallet} onCancel={() => (++flowSeq.current, setOpenFlow(null))} onConfirm={confirmOpen} />}
      {closeFlow && (
        <CloseDialog
          flow={closeFlow}
          hidePnl={hidden.pnl}
          wallet={session.wallet}
          onDismissCheckin={() => setCloseFlow((f) => (f ? { ...f, checkinDismissed: true } : f))}
          onCancel={() => (++flowSeq.current, setCloseFlow(null))}
          onConfirm={confirmClose}
        />
      )}
      {plan && (
        <ThesisSheet
          target={plan.target}
          mode={plan.mode}
          onClose={() => setPlan(null)}
          onSaved={() => {
            account.refresh();
            toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
          }}
        />
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ dialogs */

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space[4], paddingVertical: space[2], borderTopWidth: 1, borderTopColor: C.stone }} accessible accessibilityLabel={`${label}: ${value}`}>
      <T step="small" tone={C.inkSoft}>
        {label}
      </T>
      <T step="small" weight="medium" figures>
        {value}
      </T>
    </View>
  );
}

function OpenDialog({
  flow,
  symbol,
  side,
  wallet,
  onCancel,
  onConfirm,
}: {
  flow: OpenFlow;
  symbol: string;
  side: Side;
  wallet: ReturnType<typeof useSession>["wallet"];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const b = flow.build;
  const q = b?.quote ?? null;
  const live = b ? isLive(b.transaction) : false;
  const can = b ? canExecute(b.transaction, wallet) : { ok: true as const };
  const body = q
    ? s("confirm.openBody", {
        size: sizeText(symbol, q.size),
        asset: symbol,
        x: q.leverage,
        margin: money(q.collateral_usd),
        price: priceText(symbol, q.liquidation_price),
      })
    : s("confirm.waitingFigures");
  return (
    <ConfirmDialog
      visible
      tone={side}
      icon={side}
      title={s("confirm.openTitle", { side, market: waveName(symbol) })}
      body={body}
      note={b ? (live ? s("confirm.liveNote") : s("confirm.practiceNote")) : undefined}
      confirmLabel={live ? s("confirm.signInPhantom") : side === "crest" ? s("btn.openLong") : s("btn.openShort")}
      confirmDisabled={!b || !can.ok}
      busyLabel={flow.stage ? s(STAGE_LABEL[flow.stage]) : null}
      error={flow.error ?? (b && !can.ok ? s(can.code === "needs_phantom" ? "trade.err.needsPhantom" : "trade.err.wrongWallet") : null)}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      {live && q && b ? (
        <View>
          <Figure label={s("confirm.liveValue")} value={money(q.notional_usd)} />
          <Figure label={s("confirm.liveCollateral")} value={money(q.collateral_usd)} />
          <Figure label={s("ticket.fee")} value={money(q.fee_usd)} />
          <Figure label={s("ticket.entry")} value={priceText(symbol, q.est_fill_price)} />
          <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
            {b.transaction.description}
          </T>
        </View>
      ) : null}
      {flow.errorCode === "not_registered" ? <LinkButton label={s("venue.setUp")} onPress={() => (onCancel(), router.push("/venue"))} /> : null}
    </ConfirmDialog>
  );
}

function CloseDialog({
  flow,
  hidePnl,
  wallet,
  onDismissCheckin,
  onCancel,
  onConfirm,
}: {
  flow: CloseFlow;
  hidePnl: boolean;
  wallet: ReturnType<typeof useSession>["wallet"];
  onDismissCheckin: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const p = flow.position;
  const b = flow.build;
  const live = b ? isLive(b.transaction) : !p.simulated;
  const can = b ? canExecute(b.transaction, wallet) : { ok: true as const };
  const pnl = b?.estimate.est_realized_pnl_usd ?? p.unrealized_pnl_usd;
  const body =
    hidePnl || p.hidden || pnl === null
      ? s("confirm.closeBodyHidden")
      : s("confirm.closeBody", { pnl: pnl >= 0 ? s("pos.pnlUp", { amount: money(pnl) }) : s("pos.pnlDown", { amount: money(-pnl) }) });
  return (
    <ConfirmDialog
      visible
      tone="hero"
      title={s("confirm.closeTitle")}
      body={body}
      note={live ? s("confirm.liveCloseNote") : s("confirm.practiceNote")}
      confirmLabel={live ? s("confirm.signInPhantom") : s("btn.close")}
      // live: the exact figures come first; paper: wait only for the built reference
      confirmDisabled={!b || !can.ok}
      busyLabel={flow.stage ? s(STAGE_LABEL[flow.stage]) : null}
      error={flow.error ?? (b && !can.ok ? s(can.code === "needs_phantom" ? "trade.err.needsPhantom" : "trade.err.wrongWallet") : null)}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <View>
        <Figure label={waveName(p.market)} value={`${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")}, ${p.leverage}×`} />
        <Figure label={s("ticket.size")} value={`${sizeText(p.market, b?.estimate.size ?? p.size)} ${p.market}`} />
        {b?.estimate.est_fill_price != null && <Figure label={s("confirm.closeAt")} value={priceText(p.market, b.estimate.est_fill_price)} />}
        {b?.estimate.est_fee_usd != null && <Figure label={s("ticket.fee")} value={money(b.estimate.est_fee_usd)} />}
        {p.liquidation_distance_pct != null && <Figure label={s("pos.room")} value={s("pos.roomValue", { pct: pctFromPct(p.liquidation_distance_pct, 1) })} />}
        {live && b && (
          <T step="small" tone={C.inkSoft} style={{ marginTop: space[3] }}>
            {b.transaction.description}
          </T>
        )}
      </View>
      {flow.checkin && !flow.checkinDismissed ? <CheckinCard c={flow.checkin} onDismiss={onDismissCheckin} /> : null}
    </ConfirmDialog>
  );
}

