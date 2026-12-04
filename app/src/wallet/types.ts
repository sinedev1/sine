/**
 * One wallet interface for both ways to sign in.
 *
 * - practice: an ed25519 keypair made and kept on this device. It signs the
 *   backend's sign-in message and nothing else; it trades play money on the
 *   paper adapter and cannot sign Solana transactions.
 * - phantom: the user's Phantom wallet on the same phone, through Phantom's
 *   deeplinks. Needed for the live Phoenix path.
 */
export type WalletKind = "practice" | "phantom";

export interface Wallet {
  kind: WalletKind;
  /** base58 public key */
  address: string;
  /** Sign the exact bytes; returns the 64 byte ed25519 signature. */
  signMessage(message: Uint8Array): Promise<Uint8Array>;
  /**
   * Sign a serialized Solana transaction (base64, as the backend builds it) and
   * return the signed wire bytes. Nothing is sent. Practice wallets cannot.
   */
  signTransaction?(transactionBase64: string): Promise<Uint8Array>;
  /** Forget the wallet on this device (practice keeps its key; see forget()). */
  disconnect(): Promise<void>;
}

/** A wallet step the user stopped (rejected in Phantom, or cancelled waiting). */
export class WalletCancelled extends Error {
  constructor(message = "Cancelled in the wallet") {
    super(message);
  }
}
