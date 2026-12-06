/**
 * The order, as one continuous surface from the first tap to the plan.
 *
 * The screen is two regions under the header, sized from the height it
 * actually gets (a modal card on a phone, a small phone, the web frame; see
 * orderLayout): the amount at the top, the controls at the bottom. Only the
 * lower region changes state, with one shared motion (Swap):
 *   1. entry: side, the margin on the number pad with the percent shortcuts,
 *      what is available and the leverage on one row, one quiet line with the
 *      size and the liquidation price, and "Review long".
 *   2. review: the exact figures from POST /orders/build, the honest line
 *      about what happens next, Back (the amount is kept) and one confirm.
 *      "Understand this trade" (POST /orders/preview) adds no height of its
 *      own where there is none: its one sentence takes the place of the line
 *      under the amount (which only repeated the size and liquidation the
 *      figures show), the trader's own rules this order crosses sit as a
 *      neutral note above the figures, and under them the exposure, the
 *      account line and what a 1%, 2% and 5% move does, folded behind "See
 *      the scenarios" when the table would not fit (scenariosFit). It is asked
 *      for while the amount is typed (debounced), so it is usually there on
 *      arrival; the confirm never waits for it; without it nothing changes.
 *   3. working: the confirm button turns into progress in place ("Opening…",
 *      "Waiting for Phantom…"); it cannot be pressed twice; errors stay in
 *      place with the button to try again.
 *   4. done: once the backend confirms the position, the success mark and,
 *      under it, the plan as one-tap choices: the trader's playbooks first
 *      (POST /positions/:id/playbook), then "I'm wrong if…" (never a price
 *      line that liquidation reaches first), "Write it in my own words" (the
 *      plan sheet, the only extra layer) and "Skip for now". With no
 *      playbooks, one quiet link opens the playbook editor. The plan never
 *      holds the order back and is never required.
 *
 * Trading logic is as before: POST /orders/quote (debounced) -> Review ->
 * POST /orders/build -> the user's tap -> paper: POST /tx/confirm; live:
 * Phantom signs, the app sends, /tx/confirm polls (trading/execute). A live
 * order that was sent but not yet confirmed locks the flow (PendingPanel): it
 * can never be sent twice. Success is shown only for a confirmed response.
 */
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { useOrderPreview, type OrderPreview } from "../api/orderPreview";
import { tagPosition, usePlaybooks, type Playbook } from "../api/playbooks";
import { useMarket } from "../api/hooks";
import type { ConfirmResponse, OrderRequest } from "../api/types";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { AmplitudeSlider } from "../components/AmplitudeSlider";
import { goBack, HiddenValue, ScreenHeader, Segmented } from "../components/controls";
import { NumberPad, press, type PadKey } from "../components/NumberPad";
import { PlaybookEditor } from "../components/PlaybookEditor";
import { useToast } from "../components/overlays";
import { Button, IconButton, LinkButton, QuietTag, ring, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { ThesisSheet, type PlanTarget } from "../components/ThesisSheet";
import { DoneMark, Figure, NotRegisteredLink, PendingPanel, stageLabel, Swap, WorkingButton, type OpenFlow } from "../components/TradeDialogs";
import { money, parseAmount, priceText, sizeText } from "../lib/format";
import { isPracticeOnly, n, waveName } from "../lib/markets";
import { getItem, setItem } from "../lib/storage";
import { Arrive, haptic, PressableScale, SettleText, useNudge } from "../lib/motion";
import { amountFont, orderLayout, playbookFacts, quickChoices, quickFigure, quickPlan, scenarioRows, scenariosFit, type QuickWrong, type ScenarioCell } from "../lib/orderFlow";
import { MAX_AMPLITUDE, maxMargin, quote as localQuote, type Side } from "../lib/trading";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, font, num, radius, space, text } from "../theme/tokens";
import { execute, isLive, canExecute } from "../trading/execute";
import { codeOf, tradeMessage } from "../trading/messages";
import { liveSend } from "../trading/useCloseFlow";
import { useQuote } from "../trading/useQuote";

const toOrderSide = (x: Side) => (x === "crest" ? "long" : "short");
const CHIPS = [0.25, 0.5, 0.75, 1] as const;
/** The last leverage the trader chose, kept on this device. */
const LEVERAGE_KEY = "order.leverage";
const DEFAULT_LEVERAGE = 2;
const WRONG_LABEL: Record<QuickWrong, Parameters<typeof s>[0]> = { move2: "order.wrong2", move5: "order.wrong5", move10: "order.wrong10", week: "order.wrongWeek" };
/** How long "Plan saved" shows in place before the screen goes back to the market. */
const SAVED_HOLD_MS = 900;

type St = { hovered?: boolean; focused?: boolean; pressed?: boolean };
type Done = { r: ConfirmResponse; plan: PlanTarget | null };

export function OrderScreen({
  symbol,
  initialSide,
  initialLeverage = null,
  initialMargin = null,
}: {
  symbol: string;
  initialSide: Side;
  /** filled in by the agent's drafted order (1 to 20; the market's own cap still applies); null: the last leverage chosen */
  initialLeverage?: number | null;
  /** filled in by the agent's drafted order, as the pad holds it; null: empty */
  initialMargin?: string | null;
}) {
  const insets = useSafeAreaInsets();
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const detail = useMarket(symbol);
  const [side, setSide] = useState<Side>(initialSide);
  const [chosenLeverage, setChosenLeverage] = useState(initialLeverage ?? DEFAULT_LEVERAGE);
  const leverageTouched = useRef(false);
  // a drafted leverage wins over the one kept on this device (and is only kept if the trader moves the slider)
  const leveragePrefilled = useRef(initialLeverage !== null);
  const [margin, setMargin] = useState(initialMargin ?? "");
  const [showError, setShowError] = useState(false);
  const [leverageOpen, setLeverageOpen] = useState(false);
  const [openFlow, setOpenFlow] = useState<OpenFlow | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [bodyH, setBodyH] = useState(0);
  const flowSeq = useRef(0);
  // a synchronous lock: two taps in one frame can never run two confirms
  const confirming = useRef(false);
  const amountNudge = useNudge();

  const signedIn = session.status === "signedIn";
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? null;
  const practice = isPracticeOnly(d);
  // the last leverage chosen, else 2, never above what this market allows
  const maxLeverage = Math.max(1, Math.min(MAX_AMPLITUDE, n(d?.venue?.max_leverage) ?? MAX_AMPLITUDE));
  const amplitude = Math.min(chosenLeverage, maxLeverage);
  const free = account.portfolio.data?.account.cash_balance_usd ?? null;
  const balanceHidden = hidden.balances || (!!account.portfolio.data?.hidden && free === null);

  const amount = parseAmount(margin);
  const hasNumbers = Number.isFinite(amount) && amount > 0;
  const phase: "entry" | "review" | "done" = done ? "done" : openFlow ? "review" : "entry";
  const q = useQuote({ market: symbol, side: toOrderSide(side), collateral: amount, leverage: amplitude, enabled: signedIn && price !== null && phase === "entry" });
  // not enough money: a practice account can start over (Settings); a live one cannot
  const quoteRefused = q.error && codeOf(q.error) ? (codeOf(q.error) === "insufficient_balance" && account.simulated === true ? s("err.noFundsPractice") : tradeMessage(q.error)) : null;
  const lq = price !== null ? localQuote({ side, amplitude, margin: amount, price, balance: free ?? Number.POSITIVE_INFINITY }) : null;
  // the figures, best first: the built order's, the venue's quote, the local estimate
  const bq = openFlow?.build?.quote ?? null;
  const sq = bq ?? q.quote;
  const localError = lq && (hasNumbers || showError) ? lq.error : null;
  const error = localError ? s(localError === "err.noFunds" && account.simulated === true ? "err.noFundsPractice" : localError) : hasNumbers ? quoteRefused : null;
  const size = sq ? sq.size : (lq?.size ?? 0);
  const liquidation = sq ? sq.liquidation_price : (lq?.liquidation ?? 0);
  const blocked = !!lq?.error || (hasNumbers && !!quoteRefused);
  // "Understand this trade": asked for (debounced) once the amount is valid, shown only on review
  const preview = useOrderPreview(signedIn && hasNumbers && !lq?.error && phase !== "done" ? { market: symbol, side: toOrderSide(side), margin_usd: amount, leverage: amplitude } : null);

  /* ---------------------------------------------------------------- leverage */

  useEffect(() => {
    let alive = true;
    getItem(LEVERAGE_KEY).then((v) => {
      const x = Math.round(Number(v));
      if (alive && v !== null && !leverageTouched.current && !leveragePrefilled.current && Number.isFinite(x) && x >= 1) setChosenLeverage(Math.min(x, MAX_AMPLITUDE));
    });
    return () => {
      alive = false;
    };
  }, []);

  const openLeverage = useCallback(() => setLeverageOpen(true), []);
  const closeLeverage = useCallback(() => {
    setLeverageOpen(false);
    if (leverageTouched.current) void setItem(LEVERAGE_KEY, String(Math.min(chosenLeverage, maxLeverage)));
  }, [chosenLeverage, maxLeverage]);
  const changeLeverage = useCallback(
    (v: number) => {
      const next = Math.min(v, maxLeverage);
      setChosenLeverage((was) => {
        if (next !== Math.min(was, maxLeverage)) haptic.selection();
        return next;
      });
      leverageTouched.current = true;
    },
    [maxLeverage],
  );

  /* ---------------------------------------------------------------- typing (stable: the pad and chips never re-render) */

  const onKey = useCallback((k: PadKey | "clear") => {
    setMargin((v) => press(v, k));
    setShowError(false);
  }, []);
  const onChip = useCallback(
    (c: number) => {
      if (free === null) return;
      setMargin((Math.floor(maxMargin(free, amplitude) * c * 100) / 100).toFixed(2).replace(/\.00$/, ""));
      setShowError(false);
    },
    [free, amplitude],
  );

  /* ---------------------------------------------------------------- review and open */

  const buildOpen = useCallback((req: OrderRequest) => {
    const mine = ++flowSeq.current;
    setOpenFlow({ req, build: null, stage: null, error: null, errorCode: null });
    api
      .buildOrder(req)
      .then((b) => mine === flowSeq.current && setOpenFlow((f) => (f ? { ...f, build: b } : f)))
      .catch((e) => mine === flowSeq.current && setOpenFlow((f) => (f ? { ...f, error: tradeMessage(e), errorCode: codeOf(e) } : f)));
  }, []);

  const review = () => {
    if (price === null || phase !== "entry") return;
    if (!hasNumbers || blocked) {
      setShowError(true);
      haptic.error();
      amountNudge.nudge();
      return;
    }
    buildOpen({ market: symbol, side: toOrderSide(side), collateral_usd: amount, leverage: amplitude });
  };

  const back = () => {
    ++flowSeq.current;
    setOpenFlow(null);
  };

  const confirmOpen = async () => {
    const f = openFlow;
    if (!f?.build || f.pending || f.stage || confirming.current) return;
    confirming.current = true;
    const mine = flowSeq.current;
    try {
      const r = await execute(f.build, session.wallet, {
        onStage: (stage) => mine === flowSeq.current && setOpenFlow((x) => (x ? { ...x, stage, error: null } : x)),
        send: isLive(f.build.transaction) ? liveSend : undefined,
      });
      if (mine !== flowSeq.current) return;
      if (r.status !== "confirmed") {
        // never a success without the backend's confirmation: lock as sent, as a still-pending live order
        setOpenFlow((x) => (x ? { ...x, stage: null, error: null, pending: { signature: r.chain?.signature ?? "", network: f.build!.transaction.network } } : x));
        account.refresh();
        return;
      }
      const pos = r.position;
      const plan = pos && pos.status === "open" && !pos.has_thesis && (r.kind === "open" || r.kind === "add") ? { id: pos.id, market: pos.market, side: pos.side, entry_price: pos.entry_price } : null;
      haptic.success();
      setDone({ r, plan });
      setOpenFlow(null);
      account.refresh();
    } catch (e) {
      if (mine !== flowSeq.current) return;
      const code = codeOf(e);
      if (code === "expired") {
        // the blockhash ran out before signing: build again for fresh figures
        buildOpen(f.req);
        setOpenFlow((x) => (x ? { ...x, error: s("trade.err.rebuilt") } : x));
        return;
      }
      if (code === "still_pending" && e instanceof Error) {
        // sent, not confirmed yet: lock the flow so a second tap cannot build and send a second order
        const pending = { signature: e.message, network: f.build.transaction.network };
        setOpenFlow((x) => (x ? { ...x, stage: null, error: null, errorCode: code, pending } : x));
        account.refresh();
        return;
      }
      setOpenFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e), errorCode: code } : x));
      haptic.error();
    } finally {
      confirming.current = false;
    }
  };

  const checkPositions = () => {
    ++flowSeq.current;
    setOpenFlow(null);
    account.refresh();
    router.navigate("/");
  };

  useEffect(() => {
    if (!signedIn) setOpenFlow(null);
  }, [signedIn]);

  /* ---------------------------------------------------------------- layout */

  // an iOS modal card already sits below the status bar: no top inset inside it
  const topPad = Platform.OS === "ios" ? space[2] : insets.top;
  const L = bodyH > 0 ? orderLayout(bodyH) : null;
  const digits = margin === "" ? "0" : margin;

  /* ---------------------------------------------------------------- the line under the amount */

  let line: ReactNode = null;
  if (phase === "entry" && error) {
    line = (
      <T step="small" weight="medium" tone={C.trough} style={{ textAlign: "center" }}>
        {error}
      </T>
    );
  } else if (done) {
    // the filled position's own figures, not an estimate
    const pos = done.r.position;
    line =
      pos?.liquidation_price != null ? (
        <T testID="quote-line" step="small" tone={C.ink} figures style={{ textAlign: "center" }}>
          {s("order.summaryFilled", { size: sizeText(symbol, pos.size), asset: symbol, price: priceText(symbol, pos.liquidation_price) })}
        </T>
      ) : null;
  } else if (phase === "review" && preview) {
    line = (
      <T testID="preview-sentence" step="small" tone={C.ink} figures numberOfLines={3} style={{ textAlign: "center" }}>
        {preview.sentence}
      </T>
    );
  } else if (hasNumbers && price !== null && (phase !== "entry" || !blocked)) {
    line = (
      <T testID="quote-line" step="small" tone={C.ink} figures style={{ textAlign: "center" }}>
        {s("order.summary", { size: sizeText(symbol, size), asset: symbol, price: priceText(symbol, liquidation) })}
      </T>
    );
  }

  /* ---------------------------------------------------------------- the lower region, by state */

  let lower: ReactNode = null;
  if (L && price !== null) {
    if (phase === "entry") {
      lower = (
        <View style={{ flex: 1, paddingHorizontal: space[4], gap: 8 }}>
          <View style={{ height: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] }}>
            <Available signedIn={signedIn} hidden={balanceHidden} free={free} />
            <LeveragePill x={amplitude} side={side} onPress={openLeverage} />
          </View>
          <Chips can={signedIn && free !== null} onChip={onChip} />
          <NumberPad keyHeight={L.keyH} onKey={onKey} />
          {signedIn ? (
            <Button
              big
              tone={side}
              icon={hasNumbers ? (side === "crest" ? "long" : "short") : undefined}
              disabled={!hasNumbers || blocked}
              haptic="selection"
              label={!hasNumbers ? s("flow.enterAmount") : side === "crest" ? s("flow.reviewLong") : s("flow.reviewShort")}
              accessibilityHint={error ?? undefined}
              onPress={review}
            />
          ) : (
            <Button big tone="hero" icon="wallet" label={s("ticket.signIn")} onPress={() => router.push("/welcome")} />
          )}
        </View>
      );
    } else if (phase === "review" && openFlow) {
      lower = (
        <ReviewPanel
          flow={openFlow}
          symbol={symbol}
          side={side}
          tight={L.bottomH < 420}
          bottomH={L.bottomH}
          preview={preview}
          hidePnl={hidden.pnl}
          wallet={session.wallet}
          onBack={back}
          onConfirm={() => void confirmOpen()}
          onRebuild={() => buildOpen(openFlow.req)}
          onCheck={checkPositions}
        />
      );
    } else if (done) {
      lower = <DonePanel done={done} symbol={symbol} side={side} />;
    }
  }

  const body =
    L && price !== null ? (
      <>
        <Arrive style={{ height: L.topH, paddingTop: space[2], paddingHorizontal: space[4] }}>
          <Swap k={phase === "entry" ? "switch" : "badge"} style={{ height: 40, alignItems: "center" }}>
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              {phase === "entry" ? <SideSwitch side={side} onChange={setSide} /> : <SideBadge side={side} x={amplitude} />}
            </View>
          </Swap>
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 2, paddingTop: space[2] }}>
            <T step="small" weight="medium" tone={C.inkSoft}>
              {s("order.marginLabel")}
            </T>
            <Animated.View style={[amountNudge.style, { alignSelf: "stretch" }]}>
              <Amount digits={digits} empty={margin === ""} size={amountFont(L.amountSize, digits.length)} label={`${s("ticket.margin")}: ${hasNumbers ? money(amount) : "none"}`} />
            </Animated.View>
            <View style={{ minHeight: 40, justifyContent: "center", alignItems: "center", alignSelf: "stretch" }} accessibilityLiveRegion="polite">
              {line}
            </View>
          </View>
        </Arrive>
        <Arrive index={1} style={{ height: L.bottomH }}>
          <Swap k={phase} style={{ flex: 1 }}>
            {lower}
          </Swap>
        </Arrive>
      </>
    ) : null;

  return (
    <View testID="order" style={{ flex: 1, backgroundColor: C.paper, paddingTop: topPad, paddingBottom: Math.max(insets.bottom, space[3]) }}>
      <OrderHeader symbol={symbol} price={price} practice={practice} />
      {price === null ? (
        detail.loading ? (
          <Loading line={s("app.loadingMarket", { market: waveName(symbol) })} />
        ) : (
          <ErrorState failure={detail.error} onRetry={detail.refresh} />
        )
      ) : (
        <View style={{ flex: 1 }} onLayout={(e) => setBodyH(Math.round(e.nativeEvent.layout.height))}>
          {L?.scroll ? <ScrollView contentContainerStyle={{ height: L.topH + L.bottomH }}>{body}</ScrollView> : body}
        </View>
      )}

      <LeverageSheet visible={leverageOpen} x={amplitude} side={side} maxLeverage={maxLeverage} onChange={changeLeverage} onClose={closeLeverage} />
    </View>
  );
}

/* ------------------------------------------------------------------ header and top */

/** The close button, the coin and its price together on the left (the top right stays clear). */
const OrderHeader = memo(function OrderHeader({ symbol, price, practice }: { symbol: string; price: number | null; practice: boolean }) {
  return (
    <ScreenHeader
      backIcon="close"
      backLabel={s("order.close")}
      title={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], flexShrink: 1 }}>
          <TokenIcon symbol={symbol} size={28} />
          <T step="bodyL" weight="medium">
            {waveName(symbol)}
          </T>
          {price !== null && (
            <SettleText value={price} base={C.inkSoft} style={[text("body"), num]}>
              {priceText(symbol, price)}
            </SettleText>
          )}
          {practice && <QuietTag label={s("market.practiceOnly")} />}
        </View>
      }
    />
  );
});

const Amount = memo(function Amount({ digits, empty, size, label }: { digits: string; empty: boolean; size: number; label: string }) {
  const lh = Math.round(size * 1.12);
  return (
    <T
      testID="order-amount"
      accessibilityLabel={label}
      numberOfLines={1}
      style={[text("displayXl", { size }), { lineHeight: lh }, num, { color: empty ? C.stone : C.ink, textAlign: "center" }]}
    >
      <T style={{ fontSize: size * 0.5, lineHeight: lh, fontFamily: font.medium, color: empty ? C.stone : C.inkSoft }}>$</T>
      {digits}
    </T>
  );
});

const SEG = 112;

/** Long or short as one small two-part pill; the paper fill slides to the chosen side (320ms, swell). */
const SideSwitch = memo(function SideSwitch({ side, onChange }: { side: Side; onChange: (s: Side) => void }) {
  return (
    <Segmented<Side>
      look="track"
      itemWidth={SEG}
      height={40}
      label={s("pos.side")}
      value={side}
      onChange={onChange}
      options={[
        { value: "crest", label: s("app.sideLongFirst"), icon: "long", tone: C.crest },
        { value: "trough", label: s("app.sideShortFirst"), icon: "short", tone: C.trough },
      ]}
    />
  );
});

/** The side, settled, once the order is in review: the word, its icon and the leverage. */
function SideBadge({ side, x }: { side: Side; x: number }) {
  const tone = side === "crest" ? C.crest : C.trough;
  return (
    <View style={{ height: 40, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], borderRadius: radius.round, backgroundColor: side === "crest" ? C.crestSoft : C.troughSoft }}>
      <Icon name={side === "crest" ? "long" : "short"} size={18} color={tone} />
      <T step="body" weight="medium" tone={tone} figures>
        {side === "crest" ? s("app.sideLongFirst") : s("app.sideShortFirst")} · {x}×
      </T>
    </View>
  );
}

/* ------------------------------------------------------------------ entry */

const Available = memo(function Available({ signedIn, hidden, free }: { signedIn: boolean; hidden: boolean; free: number | null }) {
  if (!signedIn) return <View />;
  if (hidden)
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <T step="small" tone={C.inkSoft}>
          {s("ticket.available")}
        </T>
        <HiddenValue step="small" compact />
      </View>
    );
  return free !== null ? (
    <T step="small" tone={C.inkSoft} figures numberOfLines={1} style={{ flexShrink: 1 }}>
      {s("order.available", { amount: money(free) })}
    </T>
  ) : (
    <View />
  );
});

const LeveragePill = memo(function LeveragePill({ x, side, onPress }: { x: number; side: Side; onPress: () => void }) {
  const tone = side === "crest" ? C.crest : C.trough;
  return (
    <PressableScale
      testID="amplitude-pill"
      haptic="selection"
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={s("flow.leverage", { x })}
      accessibilityHint={s("flow.leverageHint")}
      style={(st) => [
        {
          height: 36,
          paddingLeft: space[3],
          paddingRight: space[2],
          borderRadius: radius.round,
          borderWidth: 1,
          borderColor: tone,
          flexDirection: "row",
          alignItems: "center",
          gap: space[1],
          backgroundColor: (st as St).pressed || (st as St).hovered ? (side === "crest" ? C.crestSoft : C.troughSoft) : "transparent",
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      <Icon name="leverage" size={16} color={tone} />
      <T step="small" weight="medium" tone={tone} figures>
        {s("flow.leverage", { x })}
      </T>
      <Icon name="chevron-right" size={16} color={tone} />
    </PressableScale>
  );
});

const Chips = memo(function Chips({ can, onChip }: { can: boolean; onChip: (c: number) => void }) {
  return (
    <View style={{ flexDirection: "row", gap: space[2], height: 44 }}>
      {CHIPS.map((c) => (
        <PressableScale
          key={c}
          haptic="selection"
          disabled={!can}
          onPress={() => onChip(c)}
          accessibilityRole="button"
          accessibilityLabel={c === 1 ? s("order.chipMax") : s("order.chip", { pct: `${c * 100}%` })}
          style={(st) => [
            {
              flex: 1,
              height: 44,
              borderRadius: radius.round,
              backgroundColor: (st as St).pressed || (st as St).hovered ? C.stone : C.sand,
              alignItems: "center",
              justifyContent: "center",
              opacity: can ? 1 : 0.5,
            } as ViewStyle,
            ring((st as St).focused),
          ]}
        >
          <T step="small" weight="medium" figures>
            {c === 1 ? s("order.chipMax") : `${c * 100}%`}
          </T>
        </PressableScale>
      ))}
    </View>
  );
});

const LeverageSheet = memo(function LeverageSheet({
  visible,
  x,
  side,
  maxLeverage,
  onChange,
  onClose,
}: {
  visible: boolean;
  x: number;
  side: Side;
  maxLeverage: number;
  onChange: (v: number) => void;
  onClose: () => void;
}) {
  const bottomInset = useSafeAreaInsets().bottom;
  if (!visible) return null;
  return (
    // drawn inside the order screen itself, not as a second modal: the order is already a modal
    // screen, and a modal opened on top of one does not reliably appear on a phone
    <View testID="amplitude-sheet" accessibilityViewIsModal style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, justifyContent: "flex-end", zIndex: 20, elevation: 20 }}>
      <Pressable accessible={false} onPress={onClose} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim }} />
      <View style={{ backgroundColor: C.paper, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: space[5], paddingTop: space[4], paddingBottom: space[5] + bottomInset }}>
        <View style={{ flexDirection: "row", alignItems: "center", marginBottom: space[3] }}>
          <T step="subtitle" accessibilityRole="header" style={{ flex: 1 }}>
            {s("app.amplitudeFirst")}
          </T>
          <IconButton icon="close" label={s("extra.dismiss")} onPress={onClose} />
        </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space[3] }}>
        <T step="title" tone={side === "crest" ? C.crest : C.trough} figures>
          {x}×
        </T>
        <View style={{ flexDirection: "row", gap: space[2] }}>
          <IconButton icon="minus" label={s("flow.leverageLess")} size={44} hoverFill={C.sand} haptic="selection" onPress={() => onChange(Math.max(1, x - 1))} />
          <IconButton icon="plus" label={s("flow.leverageMore")} size={44} hoverFill={C.sand} haptic="selection" onPress={() => onChange(Math.min(maxLeverage, x + 1))} />
        </View>
      </View>
      <View style={{ padding: space[3], borderRadius: radius.lg, backgroundColor: C.sand }}>{visible && <AmplitudeSlider value={x} side={side} onChange={onChange} />}</View>
      <T step="body" tone={C.inkSoft} style={{ marginTop: space[3] }}>
        {s("ticket.amplitudeHint", { x })}
      </T>
      {maxLeverage < MAX_AMPLITUDE && (
        <T step="small" tone={C.inkSoft} style={{ marginTop: space[2] }}>
          {s("order.maxLeverage", { x: maxLeverage })}
        </T>
      )}
        <View style={{ marginTop: space[4] }}>
          <Button big tone="hero" label={s("btn.done")} onPress={onClose} />
        </View>
      </View>
    </View>
  );
});

/* ------------------------------------------------------------------ review and working */

function ReviewPanel({
  flow,
  symbol,
  side,
  tight,
  bottomH,
  preview,
  hidePnl,
  wallet,
  onBack,
  onConfirm,
  onRebuild,
  onCheck,
}: {
  flow: OpenFlow;
  symbol: string;
  side: Side;
  tight: boolean;
  bottomH: number;
  preview: OrderPreview | null;
  hidePnl: boolean;
  wallet: ReturnType<typeof useSession>["wallet"];
  onBack: () => void;
  onConfirm: () => void;
  onRebuild: () => void;
  onCheck: () => void;
}) {
  const b = flow.build;
  const q = b?.quote ?? null;
  const live = b ? isLive(b.transaction) : false;
  const can = b ? canExecute(b.transaction, wallet) : { ok: true as const };
  const error = flow.error ?? (b && !can.ok ? s(can.code === "needs_phantom" ? "trade.err.needsPhantom" : "trade.err.wrongWallet") : null);
  const working = !!flow.stage;
  const building = !b && !flow.error;
  const busy = flow.stage ? stageLabel(flow.stage) : building ? s("flow.figures") : null;

  if (flow.pending) {
    return (
      <View style={{ flex: 1, paddingHorizontal: space[4], gap: space[3] }}>
        <ScrollView style={{ flex: 1 }}>
          <PendingPanel pending={flow.pending} />
        </ScrollView>
        <Button big tone="hero" icon="history" label={s("pending.check")} onPress={onCheck} />
      </View>
    );
  }

  const dash = "…";
  return (
    <View style={{ flex: 1, paddingHorizontal: space[4] }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: space[2] }}>
        {preview?.reminders.map((r) => (
          <View key={r.id} testID="preview-reminder" style={{ flexDirection: "row", gap: space[2], padding: space[3] - 2, marginBottom: space[2], borderRadius: radius.nested, backgroundColor: C.sand }}>
            <Icon name="info" size={16} color={C.inkSoft} />
            <T step="small" figures style={{ flex: 1 }}>
              {r.text}
            </T>
          </View>
        ))}
        <View style={{ padding: tight ? space[3] : space[4], paddingVertical: tight ? space[1] : space[2], borderRadius: radius.lg, backgroundColor: C.shell }}>
          <Figure first tight={tight} label={s("ticket.size")} value={q ? `${sizeText(symbol, q.size)} ${symbol}` : dash} />
          <Figure tight={tight} label={s("flow.value")} value={q ? money(q.notional_usd) : dash} />
          <Figure tight={tight} label={s("flow.entry")} value={q ? priceText(symbol, q.est_fill_price) : dash} />
          <Figure tight={tight} label={s("flow.liquidation")} value={q ? priceText(symbol, q.liquidation_price) : dash} />
          <Figure tight={tight} label={s("ticket.fee")} value={q ? money(q.fee_usd) : dash} />
        </View>
        {live && b ? (
          <T step="label" weight="regular" tone={C.inkSoft} style={{ marginTop: space[2] }}>
            {b.transaction.description}
          </T>
        ) : null}
        {preview && <Understand preview={preview} bottomH={bottomH} tight={tight} hidePnl={hidePnl} />}
      </ScrollView>
      <View style={{ gap: space[2], paddingTop: space[2] }}>
        {error ? (
          <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
            {error}
          </T>
        ) : (
          <T step="small" weight="medium" tone={C.ink}>
            {b ? (live ? s("flow.noteLive") : s("flow.notePractice")) : " "}
          </T>
        )}
        {flow.errorCode === "not_registered" ? <NotRegisteredLink onLeave={onBack} /> : null}
        <View style={{ flexDirection: "row", gap: space[2] }}>
          {!working && (
            <Button big tone="quiet" label={s("flow.back")} haptic="selection" accessibilityHint={s("flow.backHint")} onPress={onBack} style={{ alignSelf: "auto", paddingHorizontal: space[4] }} />
          )}
          <WorkingButton
            tone={side}
            icon={live ? undefined : side === "crest" ? "long" : "short"}
            label={live ? s("confirm.signInPhantom") : flow.error ? s("flow.retry") : side === "crest" ? s("btn.openLong") : s("btn.openShort")}
            busy={busy}
            disabled={!!b && !can.ok}
            onPress={() => (b ? onConfirm() : onRebuild())}
            style={{ flex: 1 }}
          />
        </View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ understand this trade */

/**
 * The preview under the figures: a heading with the exposure, the account
 * line, and the scenarios table, open when it fits and otherwise behind "See
 * the scenarios". (The sentence is the line under the amount; the rules sit
 * above the figures.) Arrives quietly; never moves the buttons (they sit
 * outside the scroll).
 */
function Understand({ preview, bottomH, tight, hidePnl }: { preview: OrderPreview; bottomH: number; tight: boolean; hidePnl: boolean }) {
  const rows = scenarioRows(preview.scenarios);
  const line = preview.account?.line ?? null;
  const fits = scenariosFit({ bottomH, tight, account: !!line, reminders: preview.reminders.length });
  const [open, setOpen] = useState(false);
  const showTable = rows.length > 0 && (fits || open);
  return (
    <Arrive small style={{ marginTop: space[3], gap: space[2] }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space[3] }}>
        <T step="small" weight="semibold" accessibilityRole="header">
          {s("preview.title")}
        </T>
        {/* alone, the exposure is the position value just above; with other positions open, the account's total after this order */}
        {/* the account line below already gives the exposure after this order: the total shows only without it */}
        {preview.account && preview.account.exposure_before_usd > 0 && !line ? (
          <T step="small" tone={C.inkSoft} figures numberOfLines={1}>
            {s("preview.exposure", { amount: money(preview.account.exposure_after_usd) })}
          </T>
        ) : null}
      </View>
      {line ? (
        <T step="small" tone={C.inkSoft} figures>
          {line}
        </T>
      ) : null}
      {showTable ? (
        <ScenarioTable rows={rows} hidePnl={hidePnl} />
      ) : rows.length > 0 ? (
        <View style={{ minHeight: 44, justifyContent: "center" }}>
          <LinkButton label={s("preview.see")} onPress={() => setOpen(true)} />
        </View>
      ) : null}
      {showTable && !fits ? (
        <View style={{ minHeight: 44, justifyContent: "center" }}>
          <LinkButton label={s("preview.hide")} onPress={() => setOpen(false)} />
        </View>
      ) : null}
    </Arrive>
  );
}

const cellSpoken = (c: ScenarioCell | null, hidePnl: boolean) =>
  c ? (c.beyond ? s("preview.beyond") : hidePnl ? c.pct : s("preview.cellSpoken", { usd: c.usd, pct: c.pct })) : "–";

function Cell({ c, tone, hidePnl }: { c: ScenarioCell | null; tone: string; hidePnl: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: "flex-end" }}>
      {c ? (
        <>
          <T step="small" weight="medium" figures tone={tone}>
            {hidePnl ? c.pct : c.usd}
          </T>
          {c.beyond ? (
            <T step="label" weight="medium" tone={C.trough}>
              {s("preview.beyond")}
            </T>
          ) : hidePnl ? null : (
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {c.pct}
            </T>
          )}
        </>
      ) : (
        <T step="small" tone={C.inkSoft}>
          –
        </T>
      )}
    </View>
  );
}

/** Price move, for you, against you: dollars over percent of margin. A row past liquidation says so instead of a percent. */
function ScenarioTable({ rows, hidePnl }: { rows: ReturnType<typeof scenarioRows>; hidePnl: boolean }) {
  return (
    <View testID="preview-scenarios" style={{ paddingHorizontal: space[3], paddingVertical: space[1], borderRadius: radius.lg, backgroundColor: C.shell }}>
      <View style={{ flexDirection: "row", gap: space[3], paddingVertical: space[1] }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <T step="label" weight="regular" tone={C.inkSoft} style={{ flex: 0.8 }}>
          {s("preview.move")}
        </T>
        <T step="label" weight="regular" tone={C.inkSoft} style={{ flex: 1, textAlign: "right" }}>
          {s("preview.favour")}
        </T>
        <T step="label" weight="regular" tone={C.inkSoft} style={{ flex: 1, textAlign: "right" }}>
          {s("preview.against")}
        </T>
      </View>
      {rows.map((r) => (
        <View
          key={r.move}
          accessible
          accessibilityLabel={s("preview.rowSpoken", { move: r.move, favour: cellSpoken(r.favour, hidePnl), against: cellSpoken(r.against, hidePnl) })}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: space[3], paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.stone }}
        >
          <T step="small" figures style={{ flex: 0.8 }}>
            {r.move}
          </T>
          <Cell c={r.favour} tone={C.crest} hidePnl={hidePnl} />
          <Cell c={r.against} tone={C.trough} hidePnl={hidePnl} />
        </View>
      ))}
      <T step="label" weight="regular" tone={C.inkSoft} style={{ paddingTop: space[1] }}>
        {s("preview.pctNote")}
      </T>
    </View>
  );
}

/* ------------------------------------------------------------------ done, then the plan */

function DonePanel({ done, symbol, side }: { done: Done; symbol: string; side: Side }) {
  const account = useAccount();
  const { userId } = useSession();
  const toast = useToast();
  const { r, plan } = done;
  const pos = r.position;
  // success is not a direction: the check sits on the indigo of the primary action, so a short never reads as an error
  const tone = C.hero;
  const pb = usePlaybooks(plan ? userId : null);
  const playbooks = pb.list ?? [];
  // the editor link only once the list answered (a missing route: no link, the step as before)
  const canSaveSetup = !!userId && pb.list !== null && !pb.failed && playbooks.length === 0;
  // "q:move5" for a one-tap line, "pb:<id>" for a playbook
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ownWords, setOwnWords] = useState(false);
  const [editor, setEditor] = useState(false);
  const savedInSheet = useRef(false);
  const [now] = useState(() => new Date());

  // "Plan saved" holds a moment in place, then the market (where the position now shows)
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(goBack, SAVED_HOLD_MS);
    return () => clearTimeout(id);
  }, [saved]);

  const run = async (k: string, step: () => Promise<unknown>) => {
    if (!plan || saving || saved) return;
    setSaving(k);
    setError(null);
    try {
      await step();
      account.refresh();
      haptic.success();
      setSaved(true);
    } catch (e) {
      setError(tradeMessage(e));
      haptic.error();
    } finally {
      setSaving(null);
    }
  };
  const pick = (w: QuickWrong) => plan && void run(`q:${w}`, () => api.saveThesis(plan.id, quickPlan(w, plan, (v) => priceText(plan.market, v))));
  const pickPlaybook = (p: Playbook) => plan && void run(`pb:${p.id}`, () => tagPosition(plan.id, p.id));

  const title = s("toast.opened", { side: side === "crest" ? "long" : "short", market: waveName(symbol) });
  // the size and liquidation are the line under the amount; the mark adds only the entry
  const line = pos ? s("flow.doneEntry", { price: priceText(symbol, pos.entry_price) }) : null;
  const liquidation = pos?.liquidation_price ?? null;
  const facts = plan ? { ...plan, leverage: pos?.leverage ?? null, liquidation } : null;

  return (
    <View style={{ flex: 1, paddingHorizontal: space[4], gap: space[4] }}>
      <DoneMark tone={tone} title={title} line={line} />
      {plan && facts ? (
        <Swap k={saved ? "saved" : "ask"} style={{ flex: 1 }}>
          {saved ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], paddingTop: space[2] }} accessibilityLiveRegion="polite">
              <Icon name="check-circle" size={20} color={C.hero} />
              <T step="body" weight="medium">
                {s("flow.saved")}
              </T>
            </View>
          ) : (
            <View style={{ flex: 1 }}>
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: space[2], paddingBottom: space[2] }}>
                {playbooks.length > 0 && (
                  <>
                    <T step="small" weight="medium" tone={C.inkSoft} accessibilityRole="header">
                      {s("flow.yourPlaybooks")}
                    </T>
                    {playbooks.map((p) => {
                      const f = playbookFacts(p.wrong_if.map((w) => (w.type === "other" ? w.raw : w)), p.max_leverage, facts, now);
                      const note = f.beyondLiq ? s("flow.pbBeyondLiq") : f.overCeiling ? s("flow.pbOver", { x: facts.leverage ?? 0, max: p.max_leverage ?? 0 }) : undefined;
                      return (
                        <PlanChoice
                          key={p.id}
                          testID="playbook-choice"
                          label={p.name}
                          sub={note}
                          figure={saving === `pb:${p.id}` ? s("flow.saving") : f.price !== null && !f.beyondLiq ? priceText(plan.market, f.price) : (f.day ?? undefined)}
                          disabled={!!saving}
                          onPress={() => pickPlaybook(p)}
                        />
                      );
                    })}
                  </>
                )}
                <T step="small" weight="medium" tone={C.inkSoft} accessibilityRole="header" style={playbooks.length > 0 ? { marginTop: space[2] } : undefined}>
                  {s("flow.planAsk")}
                </T>
                {quickChoices(plan, liquidation).map((w) => {
                  const fig = quickFigure(w, plan, now);
                  return (
                    <PlanChoice
                      key={w}
                      label={s(WRONG_LABEL[w])}
                      figure={saving === `q:${w}` ? s("flow.saving") : fig.price !== null ? priceText(plan.market, fig.price) : (fig.day ?? "")}
                      disabled={!!saving}
                      onPress={() => pick(w)}
                    />
                  );
                })}
                <PlanChoice label={s("flow.ownWords")} icon="plan" disabled={!!saving} onPress={() => setOwnWords(true)} />
                {error ? (
                  <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
                    {error}
                  </T>
                ) : (
                  <T step="label" weight="regular" tone={C.inkSoft}>
                    {s("flow.planNote")}
                  </T>
                )}
                {canSaveSetup ? (
                  <View style={{ minHeight: 44, justifyContent: "center" }}>
                    <LinkButton label={s("flow.saveSetup")} onPress={() => setEditor(true)} />
                  </View>
                ) : null}
              </ScrollView>
              <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", minHeight: 44 }}>
                <LinkButton label={s("flow.skip")} onPress={goBack} />
              </View>
            </View>
          )}
        </Swap>
      ) : (
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Button big tone="hero" label={s("btn.done")} onPress={goBack} />
        </View>
      )}
      {plan && ownWords && (
        <ThesisSheet
          target={plan}
          mode="new"
          onClose={() => {
            setOwnWords(false);
            if (savedInSheet.current) goBack();
          }}
          onSaved={() => {
            savedInSheet.current = true;
            account.refresh();
            haptic.success();
            toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
          }}
        />
      )}
      {plan && userId ? <PlaybookEditor visible={editor} playbook={null} userKey={userId} onClose={() => setEditor(false)} /> : null}
    </View>
  );
}

function PlanChoice({
  label,
  sub,
  figure,
  icon,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  /** a plain fact under the label (a playbook's ceiling or line against this position) */
  sub?: string;
  figure?: string;
  icon?: "plan";
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <PressableScale
      testID={testID}
      haptic="selection"
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[figure ? `${label}: ${figure}` : label, sub].filter(Boolean).join(". ")}
      style={(st) => [
        {
          minHeight: 48,
          paddingHorizontal: space[4],
          paddingVertical: space[2],
          borderRadius: radius.lg,
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          backgroundColor: (st as St).pressed || (st as St).hovered ? C.stone : C.sand,
          opacity: disabled ? 0.6 : 1,
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      {icon && <Icon name={icon} size={18} color={C.ink} />}
      {sub ? (
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body">{label}</T>
          <T step="small" tone={C.inkSoft} figures>
            {sub}
          </T>
        </View>
      ) : (
        <T step="body" style={{ flex: 1 }}>
          {label}
        </T>
      )}
      {figure ? (
        <T step="body" weight="medium" figures>
          {figure}
        </T>
      ) : (
        <Icon name="chevron-right" size={18} color={C.inkSoft} />
      )}
    </PressableScale>
  );
}
