/**
 * Runs a built transaction after the user's tap on an explicit confirm.
 * Nothing in this file is called from anywhere but a confirm button.
 *
 * - Paper (transaction.simulated): POST /tx/confirm { reference } executes the
 *   simulated trade. Nothing is signed; nothing goes on chain.
 * - Phoenix (live): the Phantom wallet signs the backend's unsigned transaction,
 *   the app sends it to Solana, reports the signature with POST /tx/confirm and
 *   polls until the backend reads it as confirmed or failed.
 */
import { api } from "../api/client";
import type { ConfirmResponse, UnsignedTx } from "../api/types";
import type { Wallet } from "../wallet/types";

export type Stage = "confirming" | "signing" | "sending" | "settling";

export class TradeError extends Error {
  code: string;
  // plain fields (no parameter properties) so node's type stripping can load this file in tests
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const POLL_MS = 2_000;
const POLL_FOR_MS = 120_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const isLive = (tx: UnsignedTx) => !tx.simulated;

/** Whether this wallet can carry out this transaction at all (checked before the dialog's confirm is enabled). */
export function canExecute(tx: UnsignedTx, wallet: Wallet | null): { ok: true } | { ok: false; code: string } {
  if (tx.simulated) return { ok: true };
  if (!wallet || wallet.kind !== "phantom" || !wallet.signTransaction) return { ok: false, code: "needs_phantom" };
  if (tx.signers[0] && tx.signers[0] !== wallet.address) return { ok: false, code: "wrong_wallet" };
  return { ok: true };
}

/**
 * Carry out a built transaction. `send` is the chain call (src/wallet/chain.ts),
 * passed in so practice mode never loads the live path.
 */
export async function execute(
  b: { reference: string; transaction: UnsignedTx },
  wallet: Wallet | null,
  o: {
    onStage?: (s: Stage) => void;
    send?: (signed: Uint8Array) => Promise<string>;
    /** how often and how long to ask /tx/confirm after sending (tests shorten it) */
    poll?: { everyMs: number; forMs: number };
  } = {},
): Promise<ConfirmResponse> {
  const tx = b.transaction;
  if (tx.simulated) {
    o.onStage?.("confirming");
    return api.confirm(b.reference);
  }

  const can = canExecute(tx, wallet);
  if (!can.ok) throw new TradeError(can.code, can.code);
  if (tx.expires_at && Date.parse(tx.expires_at) <= Date.now()) throw new TradeError("expired", "expired");
  if (!o.send) throw new TradeError("not_enabled", "no sender");

  o.onStage?.("signing");
  const signed = await wallet!.signTransaction!(tx.transaction);
  if (tx.expires_at && Date.parse(tx.expires_at) <= Date.now()) throw new TradeError("expired", "expired");

  o.onStage?.("sending");
  const signature = await o.send(signed);

  o.onStage?.("settling");
  const until = Date.now() + (o.poll?.forMs ?? POLL_FOR_MS);
  let last = await api.confirm(b.reference, signature);
  while (last.status === "pending" && Date.now() < until) {
    await sleep(o.poll?.everyMs ?? POLL_MS);
    last = await api.confirm(b.reference, signature);
  }
  // sent but not seen on chain yet: the caller must not offer to sign again (the message is the signature)
  if (last.status === "pending") throw new TradeError("still_pending", signature);
  if (last.status === "failed") throw new TradeError("failed_on_chain", last.chain?.explorer_url ?? signature);
  return last;
}
