/**
 * Phantom on the same phone, through Phantom's deeplinks (protocol in
 * phantomCore.ts). Kept apart from the practice wallet: nothing in practice mode
 * imports this file's state, so a failure here cannot break practice trading.
 *
 * Flow: we open https://phantom.com/ul/v1/<method>?...&redirect_link=<our URL>.
 * Phantom shows the request, then opens our redirect URL with the answer.
 * In Expo Go the redirect is exp://<mac>:8081/--/phantom/<method>; in a build
 * with the "sine" scheme it is sine://phantom/<method>. The answer arrives both
 * as a Linking "url" event and as the route src/app/phantom/[method].tsx; the
 * first to arrive wins.
 *
 * Limits: if the phone drops Expo Go from memory while Phantom is open, the
 * waiting request is lost and the user taps again. Phantom sessions do not
 * expire, so the connection is kept in secure storage and reused.
 */
import "./random";
import * as Linking from "expo-linking";
import bs58 from "bs58";
import { getJson, removeItem, setJson } from "../lib/storage";
import {
  base64ToBytes,
  connectUrl,
  dappKeysFromSecret,
  disconnectUrl,
  feePayerSigned,
  newDappKeys,
  queryParams,
  readAnswer,
  readConnect,
  readSignMessage,
  readSignTransaction,
  sharedSecret,
  signMessageUrl,
  signTransactionUrl,
  type DappKeys,
  type PhantomMethod,
} from "./phantomCore";
import { WalletCancelled, type Wallet } from "./types";

const STORE = "phantomSession";
const WAIT_MS = 3 * 60_000;
/** Shown by Phantom as the app asking; only used for its blocklist and session check. */
const APP_URL = process.env.EXPO_PUBLIC_APP_URL ?? "https://sine.trade";

type Stored = { dappSecret: string; phantomKey: string; session: string; address: string };

/** Our redirect for a method: exp://…/--/phantom/<method> in Expo Go, sine://phantom/<method> in a build. */
export const redirectFor = (method: PhantomMethod) => Linking.createURL(`phantom/${method}`);

/* ------------------------------------------------------------------ waiting for the answer */

type Waiter = { method: PhantomMethod; resolve: (p: Record<string, string>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
let waiter: Waiter | null = null;
let listening = false;

const methodOf = (url: string): PhantomMethod | null => {
  const m = /phantom\/(connect|disconnect|signMessage|signTransaction)(?:[/?#]|$)/.exec(url);
  return (m?.[1] as PhantomMethod) ?? null;
};

/** Hand an incoming URL to the waiting request. Returns true if it was Phantom's answer. */
export function deliverPhantomAnswer(method: PhantomMethod, params: Record<string, string>): boolean {
  if (!waiter || waiter.method !== method) return false;
  const w = waiter;
  waiter = null;
  clearTimeout(w.timer);
  const ans = readAnswer(params);
  if (ans.ok) w.resolve(ans.params);
  else if (ans.code === "4001") w.reject(new WalletCancelled("You declined in Phantom."));
  else w.reject(new Error(`Phantom: ${ans.message || ans.code}`));
  return true;
}

function listen() {
  if (listening) return;
  listening = true;
  Linking.addEventListener("url", ({ url }) => {
    const m = methodOf(url);
    if (m) deliverPhantomAnswer(m, queryParams(url));
  });
}

/** Stop waiting (the user tapped Cancel). */
export function cancelPhantomWait() {
  if (!waiter) return;
  const w = waiter;
  waiter = null;
  clearTimeout(w.timer);
  w.reject(new WalletCancelled());
}

export const isWaitingForPhantom = () => waiter !== null;

async function ask(method: PhantomMethod, url: string): Promise<Record<string, string>> {
  listen();
  cancelPhantomWait();
  const answer = new Promise<Record<string, string>>((resolve, reject) => {
    waiter = {
      method,
      resolve,
      reject,
      timer: setTimeout(() => {
        if (waiter?.method === method) {
          waiter = null;
          reject(new WalletCancelled("Phantom did not answer. Nothing was signed."));
        }
      }, WAIT_MS),
    };
  });
  try {
    await Linking.openURL(url);
  } catch {
    cancelPhantomWait();
    throw new Error("Phantom could not be opened. Install Phantom on this phone, then try again.");
  }
  return answer;
}

/* ------------------------------------------------------------------ the wallet */

export class PhantomWallet implements Wallet {
  readonly kind = "phantom" as const;
  readonly address: string;
  private shared: Uint8Array;

  private constructor(
    private dapp: DappKeys,
    private s: Stored,
  ) {
    this.address = s.address;
    this.shared = sharedSecret(s.phantomKey, dapp.secretKey);
  }

  /** The connection kept from last time, if any. */
  static async restore(): Promise<PhantomWallet | null> {
    const s = await getJson<Stored>(STORE);
    if (!s?.dappSecret || !s.session) return null;
    try {
      return new PhantomWallet(dappKeysFromSecret(s.dappSecret), s);
    } catch {
      return null;
    }
  }

  /** Open Phantom to connect. A fresh encryption keypair for every connect, as Phantom asks. */
  static async connect(): Promise<PhantomWallet> {
    const dapp = newDappKeys();
    const params = await ask("connect", connectUrl({ appUrl: APP_URL, dappPublicKey: dapp.publicKey, redirectLink: redirectFor("connect"), cluster: "mainnet-beta" }));
    const r = readConnect(params, dapp);
    const s: Stored = { dappSecret: bs58.encode(dapp.secretKey), phantomKey: r.phantomEncryptionPublicKey, session: r.session, address: r.publicKey };
    await setJson(STORE, s);
    return new PhantomWallet(dapp, s);
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const params = await ask(
      "signMessage",
      signMessageUrl({ dappPublicKey: this.dapp.publicKey, shared: this.shared, session: this.s.session, message, redirectLink: redirectFor("signMessage") }),
    );
    return readSignMessage(params, this.shared);
  }

  async signTransaction(transactionBase64: string): Promise<Uint8Array> {
    const params = await ask(
      "signTransaction",
      signTransactionUrl({
        dappPublicKey: this.dapp.publicKey,
        shared: this.shared,
        session: this.s.session,
        transaction: base64ToBytes(transactionBase64),
        redirectLink: redirectFor("signTransaction"),
      }),
    );
    const signed = readSignTransaction(params, this.shared);
    if (!feePayerSigned(signed, this.address)) throw new Error("Phantom returned a transaction this wallet did not sign. Nothing was sent.");
    return signed;
  }

  /** Forget the session here. Phantom is told too, but only if it opens; we do not wait for it. */
  async disconnect(): Promise<void> {
    await removeItem(STORE);
    try {
      await Linking.openURL(
        disconnectUrl({ dappPublicKey: this.dapp.publicKey, shared: this.shared, session: this.s.session, redirectLink: redirectFor("disconnect") }),
      );
    } catch {
      // Phantom not installed or not reachable: the local session is gone anyway
    }
  }

  static async forgetLocal(): Promise<void> {
    await removeItem(STORE);
  }
}
