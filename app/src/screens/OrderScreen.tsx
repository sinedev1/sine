/**
 * The order, as its own modal screen: the wave and its price at the top, the
 * side as a small toggle, one big margin amount typed on an on-screen pad,
 * one line from the live quote, the amplitude behind a pill, and one confirm
 * button. Fee and the other figures sit behind a tap on the quote line.
 *
 * Flow (unchanged): POST /orders/quote (debounced) -> Ride -> POST /orders/build
 * -> the confirm dialog with the backend's exact figures -> the user's tap ->
 * paper: POST /tx/confirm; live: Phantom signs, the app sends, /tx/confirm polls
 * -> optional thesis sheet -> back to the wave.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../api/client";
import { useMarket } from "../api/hooks";
import type { OrderRequest } from "../api/types";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { AmplitudeSlider } from "../components/AmplitudeSlider";
import { goBack, HiddenValue, ScreenHeader } from "../components/controls";
import { NumberPad } from "../components/NumberPad";
import { Sheet, useToast } from "../components/overlays";
import { Button, ring, T } from "../components/primitives";
import { ErrorState, Loading } from "../components/status";
import { ThesisSheet, type PlanTarget } from "../components/ThesisSheet";
import { Figure, OpenDialog, type OpenFlow } from "../components/TradeDialogs";
import { money, parseAmount, priceText, sizeText } from "../lib/format";
import { waveName } from "../lib/markets";
import { maxMargin, quote as localQuote, type Side } from "../lib/trading";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, font, num, radius, space, text } from "../theme/tokens";
import { execute, isLive } from "../trading/execute";
import { codeOf, tradeMessage } from "../trading/messages";
import { liveSend } from "../trading/useCloseFlow";
import { useQuote } from "../trading/useQuote";

const toOrderSide = (x: Side) => (x === "crest" ? "long" : "short");
const CHIPS = [0.25, 0.5, 0.75, 1] as const;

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
  const [amplitude, setAmplitude] = useState(5);
  const [margin, setMargin] = useState("");
  const [showError, setShowError] = useState(false);
  const [sheet, setSheet] = useState<"amplitude" | "details" | null>(null);
  const [openFlow, setOpenFlow] = useState<OpenFlow | null>(null);
  const [plan, setPlan] = useState<PlanTarget | null>(null);
  const flowSeq = useRef(0);

  const signedIn = session.status === "signedIn";
  const d = detail.data && detail.data.symbol === symbol ? detail.data : null;
  const price = d?.price.usd ?? null;
  const free = account.portfolio.data?.account.cash_balance_usd ?? null;
  const balanceHidden = hidden.balances || (!!account.portfolio.data?.hidden && free === null);

  const amount = parseAmount(margin);
  const hasNumbers = Number.isFinite(amount) && amount > 0;
  const q = useQuote({ market: symbol, side: toOrderSide(side), collateral: amount, leverage: amplitude, enabled: signedIn && price !== null });
  const quoteRefused = q.error && codeOf(q.error) ? tradeMessage(q.error) : null;
  const lq = price !== null ? localQuote({ side, amplitude, margin: amount, price, balance: free ?? Number.POSITIVE_INFINITY }) : null;
  const sq = q.quote;
  const localError = lq && (hasNumbers || showError) ? lq.error : null;
  const error = localError ? s(localError) : hasNumbers ? quoteRefused : null;
  const size = sq ? sq.size : (lq?.size ?? 0);
  const liquidation = sq ? sq.liquidation_price : (lq?.liquidation ?? 0);
  const blocked = !!lq?.error || (hasNumbers && !!quoteRefused);
  const tone = side === "crest" ? C.crest : C.trough;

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
      return;
    }
    buildOpen({ market: symbol, side: toOrderSide(side), collateral_usd: amount, leverage: amplitude });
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
      account.refresh();
      toast({ text: s("toast.opened", { side, market: waveName(symbol) }), icon: side, tone: side });
      const pos = r.position;
      if (pos && pos.status === "open" && !pos.has_thesis && (r.kind === "open" || r.kind === "add")) {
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
      setOpenFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e), errorCode: code } : x));
      if (code === "still_pending") account.refresh();
    }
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
      <Pressable
        testID="quote-line"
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
      </Pressable>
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
            <MarketGlyph symbol={symbol} size={28} />
            <T step="bodyL" weight="medium">
              {waveName(symbol)}
            </T>
          </View>
        }
        right={
          price !== null ? (
            <T step="body" weight="medium" figures style={{ paddingRight: space[3] }}>
              {priceText(symbol, price)}
            </T>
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
            <T
              testID="order-amount"
              accessibilityLabel={`${s("ticket.margin")}: ${hasNumbers ? money(amount) : "none"}`}
              numberOfLines={1}
              style={[text("displayXl", { size: bigSize }), { lineHeight: 76 }, num, { color: margin === "" ? C.stone : C.ink, textAlign: "center" }]}
            >
              <T style={{ fontSize: bigSize * 0.5, lineHeight: 76, fontFamily: font.medium, color: margin === "" ? C.stone : C.inkSoft }}>$</T>
              {digits}
            </T>
            <View style={{ minHeight: 40, justifyContent: "center", alignItems: "center" }} accessibilityLiveRegion="polite">
              {summary}
            </View>
            <Pressable
              testID="amplitude-pill"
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
              <Icon name="wave" size={18} color={tone} />
              <T step="body" weight="medium" tone={tone} figures>
                {amplitude}× {s("ticket.amplitude").toLowerCase()}
              </T>
            </Pressable>
          </View>

          <View style={{ paddingHorizontal: space[4] }}>
            <View style={{ flexDirection: "row", gap: space[2], marginBottom: space[2] }}>
              {CHIPS.map((c) => {
                const can = signedIn && free !== null;
                return (
                  <Pressable
                    key={c}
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
                  </Pressable>
                );
              })}
            </View>
            <NumberPad
              value={margin}
              keyHeight={short ? 48 : 56}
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
                  icon={side}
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
        onClose={() => setSheet(null)}
        testID="amplitude-sheet"
        footer={<Button big tone="hero" label={s("btn.done")} onPress={() => setSheet(null)} />}
      >
        <T step="title" tone={tone} figures style={{ marginBottom: space[3] }}>
          {amplitude}×
        </T>
        <View style={{ padding: space[3], borderRadius: radius.lg, backgroundColor: C.sand }}>
          <AmplitudeSlider value={amplitude} side={side} onChange={setAmplitude} />
        </View>
        <T step="body" tone={C.inkSoft} style={{ marginTop: space[3] }}>
          {s("ticket.amplitudeHint", { x: amplitude })}
        </T>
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

      {openFlow && <OpenDialog flow={openFlow} symbol={symbol} side={side} wallet={session.wallet} onCancel={() => (++flowSeq.current, setOpenFlow(null))} onConfirm={confirmOpen} />}
      {plan && (
        <ThesisSheet
          target={plan}
          mode="new"
          onClose={() => {
            setPlan(null);
            goBack();
          }}
          onSaved={() => {
            account.refresh();
            toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
          }}
        />
      )}
    </View>
  );
}

/** Crest or trough as one small two-part pill. The usual words sit in brackets here, where the side is chosen. */
function SideSwitch({ side, onChange }: { side: Side; onChange: (s: Side) => void }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={s("pos.side")} style={{ flexDirection: "row", padding: 3, borderRadius: radius.round, backgroundColor: C.sand }}>
      {(["crest", "trough"] as const).map((x) => {
        const on = side === x;
        const tone = x === "crest" ? C.crest : C.trough;
        return (
          <Pressable
            key={x}
            onPress={() => onChange(x)}
            accessibilityRole="radio"
            accessibilityLabel={s(x === "crest" ? "app.sideLongFirst" : "app.sideShortFirst")}
            accessibilityState={{ checked: on }}
            hitSlop={{ top: 4, bottom: 4 }}
            style={(st) => [
              {
                minHeight: 40,
                paddingHorizontal: space[4],
                borderRadius: radius.round,
                flexDirection: "row",
                alignItems: "center",
                gap: space[2],
                backgroundColor: on ? C.paper : "transparent",
              } as ViewStyle,
              ring((st as St).focused),
            ]}
          >
            <Icon name={x} size={18} color={on ? tone : C.inkSoft} />
            <T step="small" weight="medium" tone={on ? tone : C.inkSoft}>
              {s(x === "crest" ? "app.sideLongFirst" : "app.sideShortFirst")}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}
