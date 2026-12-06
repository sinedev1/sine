/**
 * The pieces the trade flows share, so opening and closing move the same way:
 * - Swap: one region whose content changes state (entry, review, done) with
 *   one motion: the old content fades up and out (180ms, fall) while the new
 *   fades in and rises 10px (240ms, rise), on the UI thread. Nothing else on
 *   the screen moves. With reduced motion it just changes.
 * - WorkingButton: the primary button that turns into progress in place
 *   ("Opening…", "Waiting for Phantom…") and cannot be pressed twice.
 * - Figure rows, the in-place "sent, waiting for the chain" panel, and the
 *   close sheet (one sheet: review, working, then done with the check-in).
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Linking, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { router } from "expo-router";
import type { BuildResponse, CloseBuildResponse, CloseCheckin, OrderRequest, Position } from "../api/types";
import { Icon, type IconName } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { money, pctFromPct, priceText, sizeText } from "../lib/format";
import { sine } from "../lib/motion";
import { waveName } from "../lib/markets";
import { useSession } from "../session/SessionProvider";
import { canExecute, isLive, type Stage } from "../trading/execute";
import { CheckinCard } from "./AgentCards";
import { ConfirmDialog, Sheet } from "./overlays";
import { Button, LinkButton, T } from "./primitives";

export const STAGE_LABEL: Record<Stage, Parameters<typeof s>[0]> = {
  confirming: "stage.confirming",
  signing: "stage.signing",
  sending: "stage.sending",
  settling: "stage.settling",
};

/** The working button's words for a stage: progress, with an ellipsis. */
export const stageLabel = (stage: Stage, closing = false) =>
  stage === "signing" ? s("flow.signing") : stage === "sending" ? s("flow.sending") : stage === "settling" ? s("flow.settling") : s(closing ? "flow.closing" : "flow.opening");

/**
 * A live transaction was sent but the chain has not confirmed it yet. The
 * flow locks: no confirm (a second tap could build and send a second order),
 * only the Solscan link and "Check positions".
 */
export type Pending = { signature: string; network: string };

export type OpenFlow = { req: OrderRequest; build: BuildResponse | null; stage: Stage | null; error: string | null; errorCode: string | null; pending?: Pending | null };
export type CloseFlow = {
  position: Position;
  build: CloseBuildResponse | null;
  checkin: CloseCheckin | null;
  checkinDismissed: boolean;
  stage: Stage | null;
  error: string | null;
  pending?: Pending | null;
  /** the backend confirmed the close: the sheet shows the result (and the check-in) in place */
  done?: { pnl: number | null } | null;
  /** the closed trade has a debrief: the done state offers one quiet link to it */
  debrief?: boolean;
};

/** The Solscan page for a signature on the transaction's network. */
export const solscanUrl = (p: Pending) =>
  `https://solscan.io/tx/${encodeURIComponent(p.signature)}${p.network === "solana-devnet" ? "?cluster=devnet" : ""}`;

/* ------------------------------------------------------------------ swap */

type Layer = { k: string; el: ReactNode };

function SwapLayer({ leaving, enter, onGone, children }: { leaving?: boolean; enter?: boolean; onGone?: () => void; children: ReactNode }) {
  const v = useSharedValue(enter ? 0 : 1);
  const dir = useSharedValue(leaving ? -1 : 1);
  useEffect(() => {
    if (leaving) {
      dir.value = -1;
      v.value = withTiming(0, { duration: 180, easing: sine.fall }, (finished) => {
        if (finished && onGone) scheduleOnRN(onGone);
      });
    } else if (enter) v.value = withTiming(1, { duration: 240, easing: sine.rise });
    // runs when this layer starts leaving; entering is decided at mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);
  const anim = useAnimatedStyle(() => ({ opacity: v.value, transform: [{ translateY: (1 - v.value) * (dir.value < 0 ? -6 : 10) }] }));
  return (
    <Animated.View pointerEvents={leaving ? "none" : "auto"} style={[leaving ? { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } : { flex: 1 }, anim]}>
      {children}
    </Animated.View>
  );
}

/** One region that changes state with one shared motion (see the file note). `k` names the state. */
export function Swap({ k, children, style }: { k: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const [st, setSt] = useState<{ cur: Layer; ghost: Layer | null; swapped: boolean }>({ cur: { k, el: children }, ghost: null, swapped: false });
  // keep the latest content of the current state, so the one that leaves shows what was last on screen
  if (st.cur.k !== k) setSt({ cur: { k, el: children }, ghost: reduced ? null : st.cur, swapped: true });
  else if (st.cur.el !== children) setSt({ ...st, cur: { k, el: children } });
  const clear = useCallback(() => setSt((x) => (x.ghost ? { ...x, ghost: null } : x)), []);
  return (
    <View style={style}>
      {st.ghost && st.ghost.k !== k && (
        <SwapLayer key={st.ghost.k} leaving onGone={clear}>
          {st.ghost.el}
        </SwapLayer>
      )}
      <SwapLayer key={k} enter={st.swapped && !reduced}>
        {children}
      </SwapLayer>
    </View>
  );
}

/* ------------------------------------------------------------------ the working button */

const FILL = { crest: C.crest, trough: C.trough, hero: C.hero } as const;

/**
 * The primary action. While `busy` is set it becomes progress in place: the
 * same pill and colour, the stage's words, a slow breathing sheen, and no
 * press at all, so a double tap can never submit twice.
 */
export function WorkingButton({
  label,
  busy,
  tone,
  icon,
  disabled,
  onPress,
  accessibilityHint,
  style,
}: {
  label: string;
  busy: string | null;
  tone: keyof typeof FILL;
  icon?: IconName;
  disabled?: boolean;
  onPress: () => void;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const glow = useSharedValue(0);
  useEffect(() => {
    if (!busy || reduced) {
      cancelAnimation(glow);
      glow.value = 0;
      return;
    }
    glow.value = withRepeat(withSequence(withTiming(1, { duration: 700, easing: sine.swell }), withTiming(0, { duration: 700, easing: sine.swell })), -1);
  }, [busy, reduced, glow]);
  const sheen = useAnimatedStyle(() => ({ opacity: 0.18 * glow.value }));
  if (!busy) return <Button big tone={tone} icon={icon} label={label} disabled={disabled} haptic="light" onPress={onPress} accessibilityHint={accessibilityHint} style={style} />;
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={busy}
      accessibilityState={{ busy: true, disabled: true }}
      accessibilityLiveRegion="polite"
      style={[{ minHeight: 64, borderRadius: radius.round, backgroundColor: FILL[tone], alignItems: "center", justifyContent: "center", overflow: "hidden", paddingHorizontal: space[5] }, style]}
    >
      <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.paper }, sheen]} />
      <T step="bodyL" weight="medium" tone={C.paper} numberOfLines={1}>
        {busy}
      </T>
    </View>
  );
}

/* ------------------------------------------------------------------ figures and states */

/** A label and its value on a stone hairline. `tight` for the order screen's review on a short phone. */
export function Figure({ label, value, tight, first }: { label: string; value: string; tight?: boolean; first?: boolean }) {
  return (
    <View
      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space[4], paddingVertical: tight ? space[2] : space[3], borderTopWidth: first ? 0 : 1, borderTopColor: C.stone }}
      accessible
      accessibilityLabel={`${label}: ${value}`}
    >
      <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
        {label}
      </T>
      <T step="small" weight="medium" figures>
        {value}
      </T>
    </View>
  );
}

/** "Sent, waiting for the chain", in place: what happened and the Solscan link. The caller shows "Check positions" as the one action. */
export function PendingPanel({ pending }: { pending: Pending }) {
  return (
    <View style={{ gap: space[3] }} accessibilityLiveRegion="polite">
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
          <Icon name="refresh" size={20} color={C.hero} />
        </View>
        <T step="bodyL" weight="medium" style={{ flex: 1 }}>
          {s("pending.title")}
        </T>
      </View>
      <T step="small" tone={C.inkSoft}>
        {s("trade.err.stillPending")}
      </T>
      <T step="small" weight="medium">
        {s("pending.note")}
      </T>
      <LinkButton label={s("pending.solscan")} accessibilityRole="link" onPress={() => void Linking.openURL(solscanUrl(pending))} />
    </View>
  );
}

/** The success mark: a disc in the side's colour with a check, and the line beside it. */
export function DoneMark({ title, line, tone }: { title: string; line?: string | null; tone: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }} accessible accessibilityLiveRegion="polite" accessibilityLabel={[title, line].filter(Boolean).join(". ")}>
      <View style={{ width: 44, height: 44, borderRadius: radius.round, backgroundColor: tone, alignItems: "center", justifyContent: "center" }}>
        <Icon name="check" size={24} color={C.paper} strokeWidth={2.5} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <T step="bodyL" weight="medium">
          {title}
        </T>
        {line ? (
          <T step="small" tone={C.inkSoft} figures>
            {line}
          </T>
        ) : null}
      </View>
    </View>
  );
}

/** The locked dialog after a still-pending send (the close flow still uses it; the order screen shows PendingPanel in place). */
export function PendingDialog({ pending, onCheck }: { pending: Pending; onCheck: () => void }) {
  return (
    <ConfirmDialog
      visible
      tone="hero"
      icon="refresh"
      title={s("pending.title")}
      body={s("trade.err.stillPending")}
      note={s("pending.note")}
      onCancel={onCheck}
      onConfirm={onCheck}
      actions={<Button tone="hero" icon="history" label={s("pending.check")} onPress={onCheck} />}
    >
      <LinkButton label={s("pending.solscan")} accessibilityRole="link" onPress={() => void Linking.openURL(solscanUrl(pending))} />
    </ConfirmDialog>
  );
}

type WalletT = ReturnType<typeof useSession>["wallet"];

/* ------------------------------------------------------------------ close */

/**
 * Closing, as one sheet: the figures and the button; the button turns into
 * progress in place; errors stay in the sheet with the button to try again.
 * The agent's check-in appears beside the figures when it arrives and never
 * holds the close back. When the flow carries `done` (the backend confirmed
 * the close) the same sheet shows the result with the check-in under it; a
 * `pending` flow shows the locked "sent" state with `onCheck`.
 */
export function CloseDialog({
  flow,
  hidePnl,
  wallet,
  onDismissCheckin,
  onCancel,
  onConfirm,
  onCheck,
  onDebrief,
}: {
  flow: CloseFlow;
  hidePnl: boolean;
  wallet: WalletT;
  onDismissCheckin: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  /** the locked "sent" state's one action (check positions) */
  onCheck?: () => void;
  /** opens the closed trade's debrief (offered once the flow has `debrief`) */
  onDebrief?: () => void;
}) {
  const p = flow.position;
  const b = flow.build;
  const live = b ? isLive(b.transaction) : !p.simulated;
  const can = b ? canExecute(b.transaction, wallet) : { ok: true as const };
  const pnl = b?.estimate.est_realized_pnl_usd ?? p.unrealized_pnl_usd;
  const showPnl = !(hidePnl || p.hidden);
  const body = !showPnl || pnl === null ? s("confirm.closeBodyHidden") : pnl >= 0 ? s("confirm.closeUp", { amount: money(pnl) }) : s("confirm.closeDown", { amount: money(-pnl) });
  const working = !!flow.stage;
  const state = flow.done ? "done" : flow.pending ? "pending" : "review";
  const error = flow.error ?? (b && !can.ok ? s(can.code === "needs_phantom" ? "trade.err.needsPhantom" : "trade.err.wrongWallet") : null);
  const checkin = flow.checkin && !flow.checkinDismissed ? <CheckinCard c={flow.checkin} onDismiss={onDismissCheckin} /> : null;
  const donePnl = flow.done?.pnl ?? null;

  let footer: ReactNode;
  if (state === "done") footer = <Button big tone="hero" label={s("btn.done")} onPress={onCancel} />;
  else if (state === "pending") footer = <Button big tone="hero" icon="history" label={s("pending.check")} onPress={onCheck ?? onCancel} />;
  else
    footer = (
      <View style={{ gap: space[3] }}>
        <T step="small" weight="medium">
          {live ? s("confirm.liveCloseNote") : s("flow.notePractice")}
        </T>
        {error ? (
          <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
            {error}
          </T>
        ) : null}
        <WorkingButton
          tone="hero"
          label={!b ? s("flow.figures") : live ? s("confirm.signInPhantom") : flow.error ? s("flow.retry") : s("btn.close")}
          busy={flow.stage ? stageLabel(flow.stage, true) : null}
          // live: the exact figures come first; paper: wait only for the built reference
          disabled={!b || !can.ok}
          onPress={() => {
            if (b && can.ok && !flow.stage) onConfirm();
          }}
        />
      </View>
    );

  return (
    <Sheet
      visible
      testID="close-sheet"
      title={state === "done" ? s("flow.closeDone") : state === "pending" ? s("pending.title") : s("confirm.closeTitle")}
      // the surface stays put while the close is under way
      onClose={() => !working && onCancel()}
      footer={footer}
    >
      <Swap k={state}>
        {state === "done" ? (
          <View style={{ gap: space[4], paddingBottom: space[2] }}>
            <DoneMark
              tone={C.hero}
              // the sheet's title already says "Position closed": the mark names which one
              title={`${waveName(p.market)} · ${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")} ${p.leverage}×`}
              line={!showPnl || donePnl === null ? null : donePnl >= 0 ? s("flow.closeDoneUp", { amount: money(donePnl) }) : s("flow.closeDoneDown", { amount: money(-donePnl) })}
            />
            {checkin}
            {flow.debrief && onDebrief ? <LinkButton label={s("debrief.see")} onPress={onDebrief} /> : null}
          </View>
        ) : state === "pending" && flow.pending ? (
          <PendingPanel pending={flow.pending} />
        ) : (
          <View style={{ gap: space[4], paddingBottom: space[2] }}>
            <T step="bodyL" tone={C.inkSoft} figures>
              {body}
            </T>
            <View>
              <Figure first label={waveName(p.market)} value={`${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")} ${p.leverage}×`} />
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
            {checkin}
          </View>
        )}
      </Swap>
    </Sheet>
  );
}

/** The live venue needs the account set up first: the link to do it. */
export function NotRegisteredLink({ onLeave }: { onLeave: () => void }) {
  return <LinkButton label={s("venue.setUp")} onPress={() => (onLeave(), router.push("/venue"))} />;
}
