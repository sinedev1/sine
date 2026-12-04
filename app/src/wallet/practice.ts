/**
 * The practice wallet: an ed25519 keypair generated on this device and kept in
 * secure storage. It signs the backend's sign-in message so the paper adapter
 * has an account to trade play money in. It never touches a chain.
 */
import "./random";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { getItem, removeItem, setItem } from "../lib/storage";
import type { Wallet } from "./types";

const KEY = "practiceKey";

export class PracticeWallet implements Wallet {
  readonly kind = "practice" as const;
  readonly address: string;
  private constructor(private secretKey: Uint8Array) {
    this.address = bs58.encode(secretKey.slice(32));
  }

  /** The device's practice wallet, made on first use. */
  static async load(): Promise<PracticeWallet> {
    const stored = await getItem(KEY);
    if (stored) {
      try {
        const sk = bs58.decode(stored);
        if (sk.length === 64) return new PracticeWallet(nacl.sign.keyPair.fromSecretKey(sk).secretKey);
      } catch {
        // fall through and make a fresh one
      }
    }
    const kp = nacl.sign.keyPair();
    await setItem(KEY, bs58.encode(kp.secretKey));
    return new PracticeWallet(kp.secretKey);
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    return nacl.sign.detached(message, this.secretKey);
  }

  async disconnect(): Promise<void> {
    // The key stays, so signing in again finds the same play account.
  }

  /** Delete the key: the next practice sign-in starts a new play account. */
  static async forget(): Promise<void> {
    await removeItem(KEY);
  }
}
