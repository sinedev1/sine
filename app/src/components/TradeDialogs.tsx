/**
 * The two confirm dialogs of the trade flow. Open: the backend's exact
 * figures from POST /orders/build, then the user's tap. Close: the estimate
 * from POST /positions/:id/close/build, with the check-in beside it when one
 * arrives (it never holds the close back).
 */
import { Linking, View } from "react-native";
import { router } from "expo-router";
import type { BuildResponse, CloseBuildResponse, CloseCheckin, OrderRequest, Position } from "../api/types";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { money, pctFromPct, priceText, sizeText } from "../lib/format";
import { waveName } from "../lib/markets";
import type { Side } from "../lib/trading";
import { useSession } from "../session/SessionProvider";
import { canExecute, isLive, type Stage } from "../trading/execute";
import { CheckinCard } from "./AgentCards";
import { ConfirmDialog } from "./overlays";
import { Button, LinkButton, T } from "./primitives";

export const STAGE_LABEL: Record<Stage, Parameters<typeof s>[0]> = {
  confirming: "stage.confirming",
  signing: "stage.signing",
  sending: "stage.sending",
  settling: "stage.settling",
};

/**
 * A live transaction was sent but the chain has not confirmed it yet. The
 * dialog locks: no confirm (a second tap could build and send a second order),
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
};

/** The Solscan page for a signature on the transaction's network. */
export const solscanUrl = (p: Pending) =>
  `https://solscan.io/tx/${encodeURIComponent(p.signature)}${p.network === "solana-devnet" ? "?cluster=devnet" : ""}`;

/** The locked dialog after a still-pending send: what happened, the link, and one way out. */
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

/** A label and its value on a stone hairline. */
export function Figure({ label, value }: { label: string; value: string }) {
  return (
    <View
      style={{ flexDirection: "row", justifyContent: "space-between", gap: space[4], paddingVertical: space[3], borderTopWidth: 1, borderTopColor: C.stone }}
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

export function OpenDialog({ flow, symbol, side, wallet, onCancel, onConfirm }: { flow: OpenFlow; symbol: string; side: Side; wallet: WalletT; onCancel: () => void; onConfirm: () => void }) {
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
      icon={side === "crest" ? "long" : "short"}
      title={s("confirm.openTitle", { side: side === "crest" ? "long" : "short", market: waveName(symbol) })}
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

export function CloseDialog({
  flow,
  hidePnl,
  wallet,
  onDismissCheckin,
  onCancel,
  onConfirm,
}: {
  flow: CloseFlow;
  hidePnl: boolean;
  wallet: WalletT;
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
      : pnl >= 0 ? s("confirm.closeUp", { amount: money(pnl) }) : s("confirm.closeDown", { amount: money(-pnl) });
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
        <Figure label={waveName(p.market)} value={`${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")} ${p.leverage}×`} />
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
