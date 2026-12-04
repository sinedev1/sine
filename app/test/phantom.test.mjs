// Unit tests for the Phantom deeplink protocol (src/wallet/phantomCore.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
// Plays Phantom's side with its own keypair, so the encryption is checked both ways.
import { test } from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import bs58 from "bs58";
import * as P from "../src/wallet/phantomCore.ts";

const REDIRECT = "exp://192.168.1.20:8081/--/phantom/connect";

/** Phantom's side of a session. */
function phantom() {
  const keys = nacl.box.keyPair();
  const wallet = nacl.sign.keyPair();
  return { keys, wallet, address: bs58.encode(wallet.publicKey) };
}

test("base64 round trip, including padding cases", () => {
  for (const n of [0, 1, 2, 3, 4, 5, 64, 255]) {
    const b = nacl.randomBytes(n);
    const s = P.bytesToBase64(b);
    assert.equal(s, Buffer.from(b).toString("base64"));
    assert.deepEqual(P.base64ToBytes(s), b);
  }
});

test("connect URL carries the documented parameters, URL-encoded", () => {
  const dapp = P.newDappKeys();
  const url = P.connectUrl({ appUrl: "https://sine.app", dappPublicKey: dapp.publicKey, redirectLink: REDIRECT });
  assert.ok(url.startsWith("https://phantom.com/ul/v1/connect?"));
  const q = P.queryParams(url);
  assert.equal(q.app_url, "https://sine.app");
  assert.equal(q.redirect_link, REDIRECT);
  assert.equal(q.cluster, "mainnet-beta");
  assert.deepEqual(bs58.decode(q.dapp_encryption_public_key), dapp.publicKey);
  assert.ok(!url.includes("exp://"), "redirect_link must be URL-encoded");
});

test("connect answer decrypts to the wallet and session", () => {
  const dapp = P.newDappKeys();
  const ph = phantom();
  // Phantom encrypts with its secret key and our public key
  const nonce = nacl.randomBytes(24);
  const body = JSON.stringify({ public_key: ph.address, session: "sess-123" });
  const data = nacl.box(new TextEncoder().encode(body), nonce, dapp.publicKey, ph.keys.secretKey);
  const url = `${REDIRECT}?phantom_encryption_public_key=${bs58.encode(ph.keys.publicKey)}&nonce=${bs58.encode(nonce)}&data=${bs58.encode(data)}`;
  const ans = P.readAnswer(P.queryParams(url));
  assert.equal(ans.ok, true);
  const r = P.readConnect(ans.params, dapp);
  assert.equal(r.publicKey, ph.address);
  assert.equal(r.session, "sess-123");
  // both sides derive the same shared secret
  assert.deepEqual(r.shared, nacl.box.before(dapp.publicKey, ph.keys.secretKey));
});

test("a tampered answer does not decrypt", () => {
  const dapp = P.newDappKeys();
  const ph = phantom();
  const nonce = nacl.randomBytes(24);
  const data = nacl.box(new TextEncoder().encode("{}"), nonce, dapp.publicKey, ph.keys.secretKey);
  data[0] ^= 1;
  const shared = P.sharedSecret(bs58.encode(ph.keys.publicKey), dapp.secretKey);
  assert.throws(() => P.decryptPayload(bs58.encode(data), bs58.encode(nonce), shared));
});

test("rejection is read from errorCode and errorMessage", () => {
  const ans = P.readAnswer(P.queryParams(`${REDIRECT}?errorCode=4001&errorMessage=User%20rejected%20the%20request.`));
  assert.deepEqual(ans, { ok: false, code: "4001", message: "User rejected the request." });
});

test("signMessage request: Phantom can open the payload; the answer gives a valid signature", () => {
  const dapp = P.newDappKeys();
  const ph = phantom();
  const shared = P.sharedSecret(bs58.encode(ph.keys.publicKey), dapp.secretKey);
  const message = new TextEncoder().encode("sine wants you to sign in.\nNonce: abc");
  const url = P.signMessageUrl({ dappPublicKey: dapp.publicKey, shared, session: "sess-1", message, redirectLink: "exp://x/--/phantom/signMessage" });
  assert.ok(url.startsWith("https://phantom.com/ul/v1/signMessage?"));
  const q = P.queryParams(url);
  assert.deepEqual(Object.keys(q).sort(), ["dapp_encryption_public_key", "nonce", "payload", "redirect_link"]);
  // Phantom's side
  const phShared = nacl.box.before(bs58.decode(q.dapp_encryption_public_key), ph.keys.secretKey);
  const opened = JSON.parse(new TextDecoder().decode(nacl.box.open.after(bs58.decode(q.payload), bs58.decode(q.nonce), phShared)));
  assert.equal(opened.session, "sess-1");
  assert.equal(opened.display, "utf8");
  assert.deepEqual(bs58.decode(opened.message), message);
  // Phantom answers
  const sig = nacl.sign.detached(message, ph.wallet.secretKey);
  const n2 = nacl.randomBytes(24);
  const data = nacl.box.after(new TextEncoder().encode(JSON.stringify({ signature: bs58.encode(sig) })), n2, phShared);
  const got = P.readSignMessage({ nonce: bs58.encode(n2), data: bs58.encode(data) }, shared);
  assert.ok(nacl.sign.detached.verify(message, got, ph.wallet.publicKey));
});

/** A minimal wire transaction: 1 signature slot, then a fake message. */
function unsignedTx(msg) {
  return Uint8Array.from([1, ...new Uint8Array(64), ...msg]);
}

test("signTransaction: base64 from the backend goes to Phantom as base58, signed answer is read back", () => {
  const dapp = P.newDappKeys();
  const ph = phantom();
  const shared = P.sharedSecret(bs58.encode(ph.keys.publicKey), dapp.secretKey);
  const msg = nacl.randomBytes(120);
  const tx = unsignedTx(msg);
  const fromBackend = Buffer.from(tx).toString("base64");
  const url = P.signTransactionUrl({ dappPublicKey: dapp.publicKey, shared, session: "s", transaction: P.base64ToBytes(fromBackend), redirectLink: "exp://x/--/phantom/signTransaction" });
  const q = P.queryParams(url);
  const phShared = nacl.box.before(bs58.decode(q.dapp_encryption_public_key), ph.keys.secretKey);
  const opened = JSON.parse(new TextDecoder().decode(nacl.box.open.after(bs58.decode(q.payload), bs58.decode(q.nonce), phShared)));
  assert.deepEqual(bs58.decode(opened.transaction), tx);
  // Phantom signs the message and returns the signed transaction
  const sig = nacl.sign.detached(msg, ph.wallet.secretKey);
  const signed = Uint8Array.from([1, ...sig, ...msg]);
  const n2 = nacl.randomBytes(24);
  const data = nacl.box.after(new TextEncoder().encode(JSON.stringify({ transaction: bs58.encode(signed) })), n2, phShared);
  const back = P.readSignTransaction({ nonce: bs58.encode(n2), data: bs58.encode(data) }, shared);
  assert.deepEqual(back, signed);
  assert.equal(P.firstSignature(back), bs58.encode(sig));
  assert.equal(P.sameMessage(tx, back), true);
  assert.equal(P.feePayerSigned(back, ph.address), true);
  assert.equal(P.feePayerSigned(back, bs58.encode(nacl.sign.keyPair().publicKey)), false);
  assert.throws(() => P.firstSignature(tx), /not signed/);
});

test("compact-u16 lengths", () => {
  assert.deepEqual(P.compactU16(Uint8Array.from([2])), { value: 2, size: 1 });
  assert.deepEqual(P.compactU16(Uint8Array.from([0x80, 0x01])), { value: 128, size: 2 });
  assert.deepEqual(P.compactU16(Uint8Array.from([0xff, 0xff, 0x03])), { value: 65535, size: 3 });
});

test("disconnect URL encrypts the session", () => {
  const dapp = P.newDappKeys();
  const ph = phantom();
  const shared = P.sharedSecret(bs58.encode(ph.keys.publicKey), dapp.secretKey);
  const q = P.queryParams(P.disconnectUrl({ dappPublicKey: dapp.publicKey, shared, session: "s9", redirectLink: "sine://phantom/disconnect" }));
  const phShared = nacl.box.before(dapp.publicKey, ph.keys.secretKey);
  const opened = JSON.parse(new TextDecoder().decode(nacl.box.open.after(bs58.decode(q.payload), bs58.decode(q.nonce), phShared)));
  assert.deepEqual(opened, { session: "s9" });
});
