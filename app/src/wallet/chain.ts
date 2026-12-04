/**
 * The two calls the app makes outside the sine backend, both only after the
 * user has signed in Phantom:
 *
 * 1. Sending a wallet-signed transaction to Solana. Phantom's signAndSend
 *    deeplink is deprecated, so the app sends what Phantom signed. It uses a
 *    plain public RPC address (EXPO_PUBLIC_SOLANA_RPC_URL, default Solana's
 *    public mainnet endpoint). No key: never put a keyed RPC URL in the app.
 *    The sine backend never sends; it reads the result from chain after
 *    POST /tx/confirm.
 * 2. Submitting a wallet-signed Phoenix registration to Phoenix, which adds its
 *    onboarder signature and sends it (the backend's `submit_to`).
 */
import { bytesToBase64, firstSignature } from "./phantomCore";

export const SOLANA_RPC_URL = process.env.EXPO_PUBLIC_SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";

/** Send signed wire bytes. Returns the transaction signature. */
export async function sendSignedTransaction(signed: Uint8Array): Promise<string> {
  const signature = firstSignature(signed);
  const res = await fetch(SOLANA_RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "sendTransaction",
      params: [bytesToBase64(signed), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 }],
    }),
  });
  const body = (await res.json().catch(() => null)) as { result?: string; error?: { message?: string } } | null;
  if (!res.ok || !body || body.error) {
    throw new Error(body?.error?.message ? `Solana did not accept it: ${body.error.message}` : `Solana did not accept it (${res.status})`);
  }
  return body.result ?? signature;
}

/** POST the wallet-signed registration to Phoenix (submit_to). Returns Phoenix's signature. */
export async function submitRegistration(submitTo: string, signed: Uint8Array, wallet: string): Promise<string> {
  const res = await fetch(submitTo, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ transaction: bytesToBase64(signed), traderAuthority: wallet, txFeePayer: wallet, maxPositions: 128 }),
  });
  const body = (await res.json().catch(() => null)) as { signature?: string; message?: string; error?: string } | null;
  if (!res.ok || !body?.signature) throw new Error(`Phoenix did not accept the registration${body?.message || body?.error ? `: ${body.message ?? body.error}` : ""}`);
  return body.signature;
}
