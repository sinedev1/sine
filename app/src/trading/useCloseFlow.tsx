/**
 * Closing a position: POST /positions/:id/close/build and the close check-in
 * in parallel (the check-in never holds the close back), the confirm dialog,
 * then execute (paper: POST /tx/confirm; live: Phantom signs, the app sends,
 * /tx/confirm polls). Returns the starter and the dialog to render.
 */
import { useEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { api } from "../api/client";
import { useToast } from "../components/overlays";
import { CloseDialog, type CloseFlow } from "../components/TradeDialogs";
import { haptic } from "../lib/motion";
import { useAccount } from "../session/AccountProvider";
import { useHidden, useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { execute, isLive } from "./execute";
import { codeOf, tradeMessage } from "./messages";

/** The chain sender, loaded only for a live transaction. */
export const liveSend = async (signed: Uint8Array) => (await import("../wallet/chain")).sendSignedTransaction(signed);

export function useCloseFlow() {
  const session = useSession();
  const account = useAccount();
  const hidden = useHidden();
  const toast = useToast();
  const [flow, setFlow] = useState<CloseFlow | null>(null);
  const seq = useRef(0);
  const signedIn = session.status === "signedIn";

  const start = (id: string) => {
    const position = account.open.find((p) => p.id === id);
    if (!position) {
      toast({ text: s("trade.err.offlineClose"), icon: "info", tone: "plain" });
      return;
    }
    const mine = ++seq.current;
    setFlow({ position, build: null, checkin: null, checkinDismissed: false, stage: null, error: null });
    api
      .buildClose(id)
      .then((b) => mine === seq.current && setFlow((f) => (f ? { ...f, build: b } : f)))
      .catch((e) => mine === seq.current && setFlow((f) => (f ? { ...f, error: tradeMessage(e) } : f)));
    if (session.settings?.agent_enabled !== false && session.settings?.checkins_enabled !== false) {
      api
        .closeCheckin(id, session.revealed)
        .then((c) => mine === seq.current && c.show && setFlow((f) => (f ? { ...f, checkin: c } : f)))
        .catch(() => {});
    }
  };

  const confirm = async () => {
    const f = flow;
    if (!f?.build || f.pending || f.done) return;
    const mine = seq.current;
    try {
      const r = await execute(f.build, session.wallet, {
        onStage: (stage) => mine === seq.current && setFlow((x) => (x ? { ...x, stage, error: null } : x)),
        send: isLive(f.build.transaction) ? liveSend : undefined,
      });
      if (mine !== seq.current) return;
      // confirmed by the backend: the same sheet shows the result (and keeps the check-in), no toast
      setFlow((x) => (x ? { ...x, stage: null, error: null, done: { pnl: r.realized_pnl_usd } } : x));
      account.refresh();
      haptic.success();
    } catch (e) {
      if (mine !== seq.current) return;
      if (codeOf(e) === "expired") {
        start(f.position.id);
        setFlow((x) => (x ? { ...x, error: s("trade.err.rebuilt") } : x));
        return;
      }
      if (codeOf(e) === "still_pending" && e instanceof Error) {
        // sent, not confirmed yet: lock the dialog so nothing can be sent twice
        const pending = { signature: e.message, network: f.build.transaction.network };
        setFlow((x) => (x ? { ...x, stage: null, error: null, pending } : x));
        account.refresh();
        return;
      }
      setFlow((x) => (x ? { ...x, stage: null, error: tradeMessage(e) } : x));
      haptic.error();
    }
  };

  // signed out mid-flow: drop the dialog
  useEffect(() => {
    if (!signedIn) setFlow(null);
  }, [signedIn]);

  const checkPositions = () => {
    ++seq.current;
    setFlow(null);
    account.refresh();
    router.navigate("/");
  };

  const dialog = flow ? (
    <CloseDialog
      flow={flow}
      hidePnl={hidden.pnl}
      wallet={session.wallet}
      onDismissCheckin={() => setFlow((f) => (f ? { ...f, checkinDismissed: true } : f))}
      onCancel={() => (++seq.current, setFlow(null))}
      onConfirm={confirm}
      onCheck={checkPositions}
    />
  ) : null;

  return { start, closingId: flow?.position.id ?? null, dialog };
}
