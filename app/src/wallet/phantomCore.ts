/**
 * Phantom deeplink protocol, pure functions (no React Native imports, so the
 * unit tests in app/test run them in Node).
 *
 * From Phantom's docs (docs.phantom.com/phantom-deeplinks, read 4 Dec 2026):
 * - Methods live at https://phantom.com/ul/v1/<method> (universal links; phantom.app
 *   links are being replaced by phantom.com).
 * - connect: app_url, dapp_encryption_public_key, redirect_link, cluster. Phantom
 *   answers on redirect_link with phantom_encryption_public_key, nonce and data
 *   (encrypted JSON { public_key, session }), or errorCode and errorMessage.
 * - signMessage / signTransaction / disconnect: dapp_encryption_public_key, nonce,
 *   redirect_link and payload (encrypted JSON with the session). Answers carry
 *   nonce and data (signMessage: { signature }, signTransaction: { transaction }).
 * - signAndSendTransaction is deprecated; signTransaction returns the signed
 *   transaction and the app sends it itself.
 * - Encryption: a fresh x25519 keypair per connect; the shared secret is the
 *   Diffie-Hellman of our secret key and Phantom's public key. Payloads are
 *   NaCl box (xsalsa20-poly1305) with a 24 byte nonce, as in Phantom's demo app.
 *   Keys, nonces, payloads, messages and transactions are base58.
 */
import nacl from "tweetnacl";
import bs58 from "bs58";

export const PHANTOM_BASE = "https://phantom.com/ul/v1";

export type PhantomMethod = "connect" | "disconnect" | "signMessage" | "signTransaction";
export type Cluster = "mainnet-beta" | "devnet" | "testnet";

export type DappKeys = { publicKey: Uint8Array; secretKey: Uint8Array };

/* ------------------------------------------------------------------ bytes */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[\s=]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let j = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error("Not base64");
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (buf >> bits) & 0xff;
    }
  }
  return out.slice(0, j);
}

export function utf8(s: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s);
  const bin = unescape(encodeURIComponent(s));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function fromUtf8(b: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(b);
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return decodeURIComponent(escape(bin));
}

/* ------------------------------------------------------------------ encryption */

export function newDappKeys(): DappKeys {
  return nacl.box.keyPair();
}

export function dappKeysFromSecret(secretB58: string): DappKeys {
  return nacl.box.keyPair.fromSecretKey(bs58.decode(secretB58));
}

/** The NaCl shared key from Phantom's encryption public key (base58) and our secret key. */
export function sharedSecret(phantomPublicKeyB58: string, dappSecretKey: Uint8Array): Uint8Array {
  const pk = bs58.decode(phantomPublicKeyB58);
  if (pk.length !== nacl.box.publicKeyLength) throw new Error("Phantom encryption key has the wrong length");
  return nacl.box.before(pk, dappSecretKey);
}

/** Encrypt a JSON payload for Phantom. Returns base58 nonce and payload. */
export function encryptPayload(payload: unknown, shared: Uint8Array, nonce: Uint8Array = nacl.randomBytes(nacl.box.nonceLength)) {
  const box = nacl.box.after(utf8(JSON.stringify(payload)), nonce, shared);
  return { nonce: bs58.encode(nonce), payload: bs58.encode(box) };
}

/** Decrypt Phantom's `data` with its `nonce` (both base58). Throws if it does not open. */
export function decryptPayload<T = Record<string, unknown>>(dataB58: string, nonceB58: string, shared: Uint8Array): T {
  const opened = nacl.box.open.after(bs58.decode(dataB58), bs58.decode(nonceB58), shared);
  if (!opened) throw new Error("Could not decrypt Phantom's answer");
  return JSON.parse(fromUtf8(opened)) as T;
}

/* ------------------------------------------------------------------ URLs */

function query(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

export function connectUrl(o: { appUrl: string; dappPublicKey: Uint8Array; redirectLink: string; cluster?: Cluster }): string {
  return `${PHANTOM_BASE}/connect?${query({
    app_url: o.appUrl,
    dapp_encryption_public_key: bs58.encode(o.dappPublicKey),
    redirect_link: o.redirectLink,
    cluster: o.cluster ?? "mainnet-beta",
  })}`;
}

/** A request for a method that needs a session: signMessage, signTransaction, disconnect. */
export function sessionUrl(
  method: Exclude<PhantomMethod, "connect">,
  o: { dappPublicKey: Uint8Array; shared: Uint8Array; redirectLink: string; payload: Record<string, unknown>; nonce?: Uint8Array },
): string {
  const enc = encryptPayload(o.payload, o.shared, o.nonce);
  return `${PHANTOM_BASE}/${method}?${query({
    dapp_encryption_public_key: bs58.encode(o.dappPublicKey),
    nonce: enc.nonce,
    redirect_link: o.redirectLink,
    payload: enc.payload,
  })}`;
}

export const signMessageUrl = (o: { dappPublicKey: Uint8Array; shared: Uint8Array; session: string; message: Uint8Array; redirectLink: string; nonce?: Uint8Array }) =>
  sessionUrl("signMessage", { ...o, payload: { message: bs58.encode(o.message), session: o.session, display: "utf8" } });

/** `transaction` is the serialized wire transaction (the backend sends it base64; Phantom wants base58). */
export const signTransactionUrl = (o: { dappPublicKey: Uint8Array; shared: Uint8Array; session: string; transaction: Uint8Array; redirectLink: string; nonce?: Uint8Array }) =>
  sessionUrl("signTransaction", { ...o, payload: { transaction: bs58.encode(o.transaction), session: o.session } });

export const disconnectUrl = (o: { dappPublicKey: Uint8Array; shared: Uint8Array; session: string; redirectLink: string; nonce?: Uint8Array }) =>
  sessionUrl("disconnect", { ...o, payload: { session: o.session } });

/* ------------------------------------------------------------------ answers */

/** Query parameters of a redirect URL (works on exp://, sine:// and https:// alike). */
export function queryParams(url: string): Record<string, string> {
  const q = url.indexOf("?");
  if (q < 0) return {};
  const hash = url.indexOf("#", q);
  const out: Record<string, string> = {};
  for (const part of url.slice(q + 1, hash < 0 ? undefined : hash).split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const k = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, " "));
    out[k] = eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
  }
  return out;
}

export type PhantomAnswer =
  | { ok: true; params: Record<string, string> }
  | { ok: false; code: string; message: string };

export function readAnswer(params: Record<string, string>): PhantomAnswer {
  if (params.errorCode) return { ok: false, code: params.errorCode, message: params.errorMessage ?? "" };
  return { ok: true, params };
}

export type ConnectResult = { publicKey: string; session: string; phantomEncryptionPublicKey: string; shared: Uint8Array };

export function readConnect(params: Record<string, string>, dapp: DappKeys): ConnectResult {
  const pk = params.phantom_encryption_public_key;
  if (!pk || !params.nonce || !params.data) throw new Error("Phantom's answer is missing fields");
  const shared = sharedSecret(pk, dapp.secretKey);
  const d = decryptPayload<{ public_key: string; session: string }>(params.data, params.nonce, shared);
  if (!d.public_key || !d.session) throw new Error("Phantom's answer is missing the wallet");
  return { publicKey: d.public_key, session: d.session, phantomEncryptionPublicKey: pk, shared };
}

export function readSignMessage(params: Record<string, string>, shared: Uint8Array): Uint8Array {
  const d = decryptPayload<{ signature: string }>(params.data ?? "", params.nonce ?? "", shared);
  return bs58.decode(d.signature);
}

export function readSignTransaction(params: Record<string, string>, shared: Uint8Array): Uint8Array {
  const d = decryptPayload<{ transaction: string }>(params.data ?? "", params.nonce ?? "", shared);
  return bs58.decode(d.transaction);
}

/* ------------------------------------------------------------------ transactions */

/** Solana's compact-u16 length prefix: value and bytes used. */
export function compactU16(b: Uint8Array, at = 0): { value: number; size: number } {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const x = b[at + i];
    if (x === undefined) throw new Error("Truncated transaction");
    value |= (x & 0x7f) << (7 * i);
    if ((x & 0x80) === 0) return { value, size: i + 1 };
  }
  throw new Error("Bad length prefix");
}

/** The signature slots of a wire transaction, base58 (all-zero slots are unsigned). */
export function signatures(tx: Uint8Array): string[] {
  const { value, size } = compactU16(tx);
  const out: string[] = [];
  for (let i = 0; i < value; i++) out.push(bs58.encode(tx.slice(size + i * 64, size + (i + 1) * 64)));
  return out;
}

/** The fee payer's signature, which is the transaction id on Solana. */
export function firstSignature(tx: Uint8Array): string {
  const { size } = compactU16(tx);
  const sig = tx.slice(size, size + 64);
  if (sig.length !== 64 || sig.every((x) => x === 0)) throw new Error("The transaction is not signed");
  return bs58.encode(sig);
}

/** The message bytes (what the signatures cover). */
export function messageBytes(tx: Uint8Array): Uint8Array {
  const { value, size } = compactU16(tx);
  return tx.slice(size + value * 64);
}

/** Whether the wallet returned exactly the message we asked it to sign (it may add instructions). */
export function sameMessage(unsigned: Uint8Array, signed: Uint8Array): boolean {
  const a = messageBytes(unsigned);
  const b = messageBytes(signed);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Whether the fee payer slot holds a valid signature by `wallet` over the signed message. */
export function feePayerSigned(signed: Uint8Array, wallet: string): boolean {
  const { size } = compactU16(signed);
  return nacl.sign.detached.verify(messageBytes(signed), signed.slice(size, size + 64), bs58.decode(wallet));
}

export { bs58, nacl };
