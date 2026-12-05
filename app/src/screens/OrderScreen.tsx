/**
 * The order, as its own modal screen: the market and its price at the top, the
 * side as a small toggle, one big margin amount typed on an on-screen pad,
 * one line from the live quote, the leverage behind a pill, an optional
 * "Why this trade?" row, and one confirm button. Fee and the other figures sit
 * behind a tap on the quote line.
 *
 * Flow (unchanged): POST /orders/quote (debounced) -> Open -> POST /orders/build
 * -> the confirm dialog with the backend's exact figures -> the user's tap ->
 * paper: POST /tx/confirm; live: Phantom signs, the app sends, /tx/confirm polls
 * -> a short success moment -> the thesis sheet (with what was typed in "Why
 * this trade?") -> back to the market. A live order that was sent but not yet
 * confirmed locks the dialog (see PendingDialog): it can never be sent twice.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { useMarket } from "../api/hooks";
import type { OrderRequest } from "../api/types";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { AmplitudeSlider } from "../components/AmplitudeSlider";
import { Choice, goBack, HiddenValue, ScreenHeader, TextField } from "../components/controls";
import { NumberPad } from "../components/NumberPad";
import { Sheet, useToast } from "../components/overlays";
import { Button, QuietTag, ring, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { ThesisSheet, type PlanTarget, type PrePlan, type WrongIf } from "../components/ThesisSheet";
import { Figure, OpenDialog, PendingDialog, type OpenFlow } from "../components/TradeDialogs";
import { money, parseAmount, priceText, sizeText } from "../lib/format";
import { isPracticeOnly, n, waveName } from "../lib/markets";
import { getItem, setItem } from "../lib/storage";
import { FadeInView, FlashText, haptic, PressableScale, useBump, useShake } from "../lib/motion";
import { MAX_AMPLITUDE, maxMargin, quote as localQuote, type Side } from "../lib/trading";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, duration, font, num, radius, space, text } from "../theme/tokens";
import { execute, isLive } from "../trading/execute";
import { codeOf, tradeMessage } from "../trading/messages";
import { liveSend } from "../trading/useCloseFlow";
import { useQuote } from "../trading/useQuote";

const toOrderSide = (x: Side) => (x === "crest" ? "long" : "short");
const CHIPS = [0.25, 0.5, 0.75, 1] as const;
/** The last leverage the trader chose, kept on this device. */
const LEVERAGE_KEY = "order.leverage";
const DEFAULT_LEVERAGE = 2;
const WRONG: { value: WrongIf; label: Parameters<typeof s>[0] }[] = [
  { value: "move5", label: "order.wrong5" },
  { value: "move10", label: "order.wrong10" },
  { value: "week", label: "order.wrongWeek" },
  { value: "none", label: "order.wrongNone" },
];

type St = { hovered?: boolean; focused?: boolean; pressed?: boolean };

export function OrderScreen({ symbol, initialSide }: { symbol: string; initialSide: Side }) {
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const detail = useMarket(symbol);
  const [side, setSide] = useState<Side>(initialSide);
  const [chosenLeverage, setChosenLeverage] = useState(DEFAULT_LEVERAGE);
  const leverageTouched = useRef(false);
  const [margin, setMargin] = useState("");
  const [showError, setShowError] = useState(false);
  const [sheet, setSheet] = useState<"amplitude" | "details" | "plan" | null>(null);
  const [openFlow, setOpenFlow] = useState<OpenFlow | null>(null);
  const [plan, setPlan] = useState<PlanTarget | null>(null);
  // "Why this trade?" before the order: optional, never blocks it, carried into the plan after the fill
  const [prePlan, setPrePlan] = useState<PrePlan>({ why: "", wrong: null });
  const [planCarry, setPlanCarry] = useState<PrePlan | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const reduced = useReducedMotion();
  const flowSeq = useRef(0);
  const amountShake = useShake();
  const amountBump = useBump(margin);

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
  const q = useQuote({ market: symbol, side: toOrderSide(side), collateral: amount, leverage: amplitude, enabled: signedIn && price !== null });
  // not enough money: a practice account can start over (Settings); a live one cannot
  const quoteRefused = q.error && codeOf(q.error) ? (codeOf(q.error) === "insufficient_balance" && account.simulated === true ? s("err.noFundsPractice") : tradeMessage(q.error)) : null;
  const lq = price !== null ? localQuote({ side, amplitude, margin: amount, price, balance: free ?? Number.POSITIVE_INFINITY }) : null;
  const sq = q.quote;
  const localError = lq && (hasNumbers || showError) ? lq.error : null;
  const error = localError ? s(localError === "err.noFunds" && account.simulated === true ? "err.noFundsPractice" : localError) : hasNumbers ? quoteRefused : null;
  const size = sq ? sq.size : (lq?.size ?? 0);
  const liquidation = sq ? sq.liquidation_price : (lq?.liquidation ?? 0);
  const blocked = !!lq?.error || (hasNumbers && !!quoteRefused);
  const tone = side === "crest" ? C.crest : C.trough;

  /* ---------------------------------------------------------------- leverage */

  useEffect(() => {
    let alive = true;
    getItem(LEVERAGE_KEY).then((v) => {
      const x = Math.round(Number(v));
      if (alive && v !== null && !leverageTouched.current && Number.isFinite(x) && x >= 1) setChosenLeverage(Math.min(x, MAX_AMPLITUDE));
    });
    return () => {
      alive = false;
    };
  }, []);

  const closeLeverage = () => {
    setSheet(null);
    if (leverageTouched.current) void setItem(LEVERAGE_KEY, String(amplitude));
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
    if (blocked) {
      setShowError(true);
      haptic.error();
      amountShake.shake();
      return;
    }
    buildOpen({ market: symbol, side: toOrderSide(side), collateral_usd: amount, leverage: amplitude });
  };

  const confirmOpen = async () => {
    const f = openFlow;
    if (!f?.build || f.pending) return;
    const mine = flowSeq.current;
    try {
      const r = await execute(f.build, session.wallet, {
        onStage: (stage) => mine === flowSeq.current && setOpenFlow((x) => (x ? { ...x, stage, error: null } : x)),
        send: isLive(f.build.transaction) ? liveSend : undefined,
      });
      if (mine !== flowSeq.current) return;
      setOpenFlow(null);
      account.refresh();
      const line = s("toast.opened", { side: side === "crest" ? "long" : "short", market: waveName(symbol) });
      // the success moment: a check grows in, then the plan sheet or the market
      haptic.success();
      setDone(line);
      await new Promise((r2) => setTimeout(r2, reduced ? 350 : 1100));
      setDone(null);
      toast({ text: line, icon: side === "crest" ? "long" : "short", tone: side });
      const pos = r.position;
      if (pos && pos.status === "open" && !pos.has_thesis && (r.kind === "open" || r.kind === "add")) {
        setPlanCarry(prePlan.why.trim() || (prePlan.wrong && prePlan.wrong !== "none") ? prePlan : null);
        setPlan({ id: pos.id, market: pos.market, side: pos.side, entry_price: pos.entry_price });
      } else goBack();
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
        // sent, not confirmed yet: lock the dialog so a second tap cannot build and send a second order
        const pending = { signature: e.message, network: f.build.transaction.network };
        setOpenFlow((x) => (x ? { ...x, stage: null, error: null, errorCode: code, pending } : x));
        account.refresh();
        return;
      }
      setOpenFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e), errorCode: code } : x));
      haptic.error();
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

  /* ---------------------------------------------------------------- render */

  const short = winH < 780;
  const digits = margin === "" ? "0" : margin;
  const bigSize = digits.length <= 5 ? (short ? 56 : 66) : digits.length <= 7 ? 54 : 44;
  const busy = !!openFlow && !openFlow.build && !openFlow.error;

  let summary: ReactNode;
  if (error) {
    summary = (
      <T step="small" weight="medium" tone={C.trough} style={{ textAlign: "center" }}>
        {error}
      </T>
    );
  } else if (hasNumbers && price !== null) {
    summary = (
      <PressableScale
        testID="quote-line"
        haptic="selection"
        onPress={() => setSheet("details")}
        accessibilityRole="button"
        accessibilityHint={s("order.detailsTitle")}
        hitSlop={8}
        style={(st) => [{ flexDirection: "row", alignItems: "center", gap: space[1], minHeight: 32 }, ring((st as St).focused)]}
      >
        <T step="small" tone={C.inkSoft} figures numberOfLines={1} style={{ flexShrink: 1 }}>
          {s("order.summary", { size: sizeText(symbol, size), asset: symbol, price: priceText(symbol, liquidation) })}
        </T>
        <Icon name="info" size={16} color={C.inkSoft} />
      </PressableScale>
    );
  } else if (signedIn) {
    summary = balanceHidden ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <T step="small" tone={C.inkSoft}>
          {s("ticket.available")}
        </T>
        <HiddenValue step="small" compact />
      </View>
    ) : free !== null ? (
      <T step="small" tone={C.inkSoft} figures>
        {s("order.available", { amount: money(free) })}
      </T>
    ) : null;
  }

  return (
    <View testID="order" style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top, paddingBottom: insets.bottom + space[3] }}>
      <ScreenHeader
        backIcon="close"
        backLabel={s("order.close")}
        title={
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
            <TokenIcon symbol={symbol} size={28} />
            <T step="bodyL" weight="medium">
              {waveName(symbol)}
            </T>
            {practice && <QuietTag label={s("market.practiceOnly")} />}
          </View>
        }
        right={
          price !== null ? (
            <FlashText value={price} style={[text("body", { weight: "medium" }), num, { paddingRight: space[3] }]}>
              {priceText(symbol, price)}
            </FlashText>
          ) : null
        }
      />

      {price === null ? (
        detail.loading ? (
          <Loading line={s("app.loadingMarket", { market: waveName(symbol) })} />
        ) : (
          <ErrorState failure={detail.error} onRetry={detail.refresh} />
        )
      ) : (
        <>
          <View style={{ alignItems: "center", paddingTop: space[2] }}>
            <SideSwitch side={side} onChange={setSide} />
          </View>

          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space[4], gap: space[1] }}>
            <T step="small" weight="medium" tone={C.inkSoft}>
              {s("order.marginLabel")}
            </T>
            <Animated.View style={[amountShake.style, { alignSelf: "stretch" }]}>
              <Animated.View style={amountBump}>
                <T
                  testID="order-amount"
                  accessibilityLabel={`${s("ticket.margin")}: ${hasNumbers ? money(amount) : "none"}`}
                  numberOfLines={1}
                  style={[text("displayXl", { size: bigSize }), { lineHeight: 76 }, num, { color: margin === "" ? C.stone : C.ink, textAlign: "center" }]}
                >
                  <T style={{ fontSize: bigSize * 0.5, lineHeight: 76, fontFamily: font.medium, color: margin === "" ? C.stone : C.inkSoft }}>$</T>
                  {digits}
                </T>
              </Animated.View>
            </Animated.View>
            <View style={{ minHeight: 40, justifyContent: "center", alignItems: "center" }} accessibilityLiveRegion="polite">
              {summary}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", columnGap: space[2], rowGap: space[1] }}>
            <PressableScale
              testID="amplitude-pill"
              haptic="selection"
              onPress={() => setSheet("amplitude")}
              accessibilityRole="button"
              accessibilityLabel={`${s("extra.amplitudeShort")}: ${amplitude}×`}
              style={(st) => [
                {
                  minHeight: 44,
                  paddingHorizontal: space[4],
                  borderRadius: radius.round,
                  borderWidth: 1,
                  borderColor: tone,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space[2],
                  backgroundColor: (st as St).pressed || (st as St).hovered ? (side === "crest" ? C.crestSoft : C.troughSoft) : "transparent",
                } as ViewStyle,
                ring((st as St).focused),
              ]}
            >
              <Icon name="leverage" size={18} color={tone} />
              <T step="body" weight="medium" tone={tone} figures>
                {amplitude}× {s("ticket.amplitude").toLowerCase()}
              </T>
            </PressableScale>
            {signedIn && <PlanRow plan={prePlan} onPress={() => setSheet("plan")} />}
            </View>
          </View>

          <View style={{ paddingHorizontal: space[4] }}>
            <View style={{ flexDirection: "row", gap: space[2], marginBottom: space[2] }}>
              {CHIPS.map((c) => {
                const can = signedIn && free !== null;
                return (
                  <PressableScale
                    key={c}
                    haptic="selection"
                    disabled={!can}
                    onPress={() => {
                      if (free === null) return;
                      setMargin((Math.floor(maxMargin(free, amplitude) * c * 100) / 100).toFixed(2).replace(/\.00$/, ""));
                      setShowError(false);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={c === 1 ? s("order.chipMax") : s("order.chip", { pct: `${c * 100}%` })}
                    style={(st) => [
                      {
                        flex: 1,
                        minHeight: 44,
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
                );
              })}
            </View>
            <NumberPad
              value={margin}
              keyHeight={short ? 46 : 52}
              onChange={(v) => {
                setMargin(v);
                setShowError(false);
              }}
            />
            <View style={{ marginTop: space[3] }}>
              {signedIn ? (
                <Button
                  big
                  tone={side}
                  icon={side === "crest" ? "long" : "short"}
                  disabled={blocked || busy}
                  label={busy ? s("ticket.preparing") : side === "crest" ? s("btn.openLong") : s("btn.openShort")}
                  accessibilityHint={error ?? undefined}
                  onPress={submit}
                />
              ) : (
                <Button big tone="hero" icon="wallet" label={s("ticket.signIn")} onPress={() => router.push("/welcome")} />
              )}
            </View>
          </View>
        </>
      )}

      <Sheet
        visible={sheet === "amplitude"}
        title={s("app.amplitudeFirst")}
        onClose={closeLeverage}
        testID="amplitude-sheet"
        footer={<Button big tone="hero" label={s("btn.done")} onPress={closeLeverage} />}
      >
        <T step="title" tone={tone} figures style={{ marginBottom: space[3] }}>
          {amplitude}×
        </T>
        <View style={{ padding: space[3], borderRadius: radius.lg, backgroundColor: C.sand }}>
          <AmplitudeSlider
            value={amplitude}
            side={side}
            onChange={(v) => {
              const next = Math.min(v, maxLeverage);
              if (next !== amplitude) haptic.selection();
              leverageTouched.current = true;
              setChosenLeverage(next);
            }}
          />
        </View>
        <T step="body" tone={C.inkSoft} style={{ marginTop: space[3] }}>
          {s("ticket.amplitudeHint", { x: amplitude })}
        </T>
        {maxLeverage < MAX_AMPLITUDE && (
          <T step="small" tone={C.inkSoft} style={{ marginTop: space[2] }}>
            {s("order.maxLeverage", { x: maxLeverage })}
          </T>
        )}
      </Sheet>

      <Sheet
        visible={sheet === "plan"}
        title={s("thesis.title")}
        onClose={() => setSheet(null)}
        testID="preplan-sheet"
        footer={<Button big tone="hero" label={s("btn.done")} onPress={() => setSheet(null)} />}
      >
        <View style={{ gap: space[4], paddingBottom: space[2] }}>
          <TextField
            testID="preplan-why"
            value={prePlan.why}
            onChangeText={(v) => setPrePlan((p) => ({ ...p, why: v.slice(0, 280) }))}
            placeholder={s(side === "crest" ? "thesis.whyPlaceholderLong" : "thesis.whyPlaceholderShort", { market: waveName(symbol) })}
            accessibilityLabel={s("thesis.why")}
            returnKeyType="done"
            maxLength={280}
          />
          <View style={{ gap: space[2] }}>
            <T step="small" weight="medium">
              {s("order.wrongIf")}
            </T>
            <Choice<WrongIf>
              label={s("order.wrongIf")}
              value={prePlan.wrong}
              onChange={(v) => setPrePlan((p) => ({ ...p, wrong: v }))}
              options={WRONG.map((w) => ({ value: w.value, label: s(w.label) }))}
            />
          </View>
          <T step="small" tone={C.inkSoft}>
            {s("order.planFoot")}
          </T>
        </View>
      </Sheet>

      <Sheet visible={sheet === "details"} title={s("order.detailsTitle")} onClose={() => setSheet(null)} testID="details-sheet">
        {lq && (
          <View style={{ paddingBottom: space[3] }}>
            <Figure label={s("ticket.margin")} value={money(hasNumbers ? amount : 0)} />
            <Figure label={s("ticket.size")} value={`${sizeText(symbol, hasNumbers ? size : 0)} ${symbol}`} />
            <Figure label={s("ticket.entry")} value={priceText(symbol, sq ? sq.est_fill_price : price ?? 0)} />
            <Figure label={s("ticket.fee")} value={money(hasNumbers ? (sq ? sq.fee_usd : lq.fee) : 0)} />
            <Figure label={s("app.liquidationFirst")} value={hasNumbers ? priceText(symbol, liquidation) : s("extra.notSet")} />
            {hasNumbers && (
              <T step="small" figures style={{ marginTop: space[3] }}>
                {s(side === "crest" ? "ticket.liquidationPlainLong" : "ticket.liquidationPlainShort", { market: symbol, price: priceText(symbol, liquidation) })}
              </T>
            )}
            <T step="label" weight="regular" tone={C.inkSoft} style={{ marginTop: space[3] }}>
              {sq ? s("ticket.quoted") : hasNumbers && q.loading ? s("ticket.quoting") : s("app.estimate")}
            </T>
          </View>
        )}
      </Sheet>

      {done && <SuccessMoment line={done} tone={tone} />}
      {openFlow?.pending ? (
        <PendingDialog pending={openFlow.pending} onCheck={checkPositions} />
      ) : openFlow ? (
        <OpenDialog flow={openFlow} symbol={symbol} side={side} wallet={session.wallet} onCancel={() => (++flowSeq.current, setOpenFlow(null))} onConfirm={confirmOpen} />
      ) : null}
      {plan && (
        <ThesisSheet
          target={plan}
          mode="new"
          prefill={planCarry}
          onClose={() => {
            setPlan(null);
            goBack();
          }}
          onSaved={() => {
            account.refresh();
            haptic.success();
            toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
          }}
        />
      )}
    </View>
  );
}

const SEG = 112;

/** "Why this trade?" as one quiet row; what was typed shows in place of the prompt. */
function PlanRow({ plan, onPress }: { plan: PrePlan; onPress: () => void }) {
  const why = plan.why.trim();
  const wrong = plan.wrong && plan.wrong !== "none" ? s(WRONG.find((w) => w.value === plan.wrong)!.label) : null;
  const filled = why !== "" || !!wrong;
  const line = filled ? [why ? `“${why}”` : null, wrong ? s("order.wrongIfLine", { what: `${wrong.charAt(0).toLowerCase()}${wrong.slice(1)}` }) : null].filter(Boolean).join(" · ") : s("order.planRow");
  return (
    <PressableScale
      testID="preplan-row"
      haptic="selection"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={filled ? `${s("thesis.title")}: ${line}` : s("order.planRow")}
      accessibilityHint={s("order.planRowHint")}
      hitSlop={6}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 36, maxWidth: "100%", paddingHorizontal: space[2] } as ViewStyle, ring((st as St).focused)]}
    >
      <Icon name={filled ? "check" : "agent"} size={16} color={filled ? C.ink : C.inkSoft} />
      <T step="small" tone={filled ? C.ink : C.inkSoft} numberOfLines={1} style={{ flexShrink: 1, fontStyle: why ? "italic" : "normal" }}>
        {line}
      </T>
      {!filled && (
        <T step="small" tone={C.inkSoft}>
          {s("order.planOptional")}
        </T>
      )}
    </PressableScale>
  );
}

/** Long or short as one small two-part pill; the paper pill slides to the chosen side. */
function SideSwitch({ side, onChange }: { side: Side; onChange: (s: Side) => void }) {
  const x = useSharedValue(side === "crest" ? 0 : SEG);
  useEffect(() => {
    x.value = withTiming(side === "crest" ? 0 : SEG, { duration: duration.base });
  }, [side, x]);
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={s("pos.side")} style={{ flexDirection: "row", padding: 3, borderRadius: radius.round, backgroundColor: C.sand }}>
      <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 3, left: 3, width: SEG, height: 40, borderRadius: radius.round, backgroundColor: C.paper }, pill]} />
      {(["crest", "trough"] as const).map((x2) => {
        const on = side === x2;
        const tone = x2 === "crest" ? C.crest : C.trough;
        return (
          <Pressable
            key={x2}
            onPress={() => {
              if (on) return;
              haptic.selection();
              onChange(x2);
            }}
            accessibilityRole="radio"
            accessibilityLabel={s(x2 === "crest" ? "app.sideLongFirst" : "app.sideShortFirst")}
            accessibilityState={{ checked: on }}
            hitSlop={{ top: 4, bottom: 4 }}
            style={(st) => [
              {
                width: SEG,
                minHeight: 40,
                borderRadius: radius.round,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: space[2],
              } as ViewStyle,
              ring((st as St).focused),
            ]}
          >
            <Icon name={x2 === "crest" ? "long" : "short"} size={18} color={on ? tone : C.inkSoft} />
            <T step="small" weight="medium" tone={on ? tone : C.inkSoft}>
              {s(x2 === "crest" ? "app.sideLongFirst" : "app.sideShortFirst")}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The moment an order fills: a disc in the side's colour grows in with a check, a ring spreads and fades. */
function SuccessMoment({ line, tone }: { line: string; tone: string }) {
  const spread = useSharedValue(0);
  useEffect(() => {
    spread.value = withDelay(120, withTiming(1, { duration: 700 }));
  }, [spread]);
  const ringStyle = useAnimatedStyle(() => ({ opacity: 0.5 * (1 - spread.value), transform: [{ scale: 1 + spread.value * 0.9 }] }));
  return (
    <FadeInView
      ms={160}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(242, 236, 225, 0.94)", gap: space[5] }}
    >
      <View style={{ width: 112, height: 112, alignItems: "center", justifyContent: "center" }}>
        <Animated.View style={[{ position: "absolute", width: 112, height: 112, borderRadius: radius.round, borderWidth: 3, borderColor: tone }, ringStyle]} />
        <FadeInView ms={420} from={0.4} style={{ width: 112, height: 112, borderRadius: radius.round, backgroundColor: tone, alignItems: "center", justifyContent: "center" }}>
          <Icon name="check" size={56} color={C.paper} strokeWidth={2.5} />
        </FadeInView>
      </View>
      <FadeInView delay={180} ms={300} rise={8} style={{ alignItems: "center", paddingHorizontal: space[6] }}>
        <T step="subtitle" accessibilityLiveRegion="polite" style={{ textAlign: "center" }}>
          {line}
        </T>
      </FadeInView>
    </FadeInView>
  );
}
