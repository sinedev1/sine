// Unit tests for running a built transaction (src/trading/execute.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
// A fake wallet signs, a fake sender "sends", and the API's confirm call is
// replaced, so nothing touches a network or a chain.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// the app imports without extensions ("../api/client"); let node find the .ts file
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

const { execute, TradeError } = await import("../src/trading/execute.ts");
const { api } = await import("../src/api/client.ts");

const WALLET_ADDRESS = "FakeWa11et1111111111111111111111111111111111";
const SIGNATURE = "5igFakeSignature";
const FAST = { everyMs: 1, forMs: 30 };

/** A built live transaction, as POST /orders/build returns it. */
function liveBuild(over = {}) {
  return {
    reference: "ref-1",
    transaction: {
      transaction: "AQID",
      simulated: false,
      network: "solana-mainnet",
      adapter: "phoenix",
      description: "Open a long",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      signers: [WALLET_ADDRESS],
      last_valid_block_height: "1",
      simulation: null,
      ...over,
    },
  };
}

/** A Phantom-like wallet that records what it signed. */
function fakeWallet(address = WALLET_ADDRESS) {
  const signed = [];
  return {
    signed,
    kind: "phantom",
    address,
    signMessage: async () => new Uint8Array(64),
    signTransaction: async (b64) => {
      signed.push(b64);
      return new Uint8Array([1, 2, 3]);
    },
    disconnect: async () => {},
  };
}

const confirmed = (over = {}) => ({
  status: "confirmed",
  simulated: false,
  adapter: "phoenix",
  reference: "ref-1",
  kind: "open",
  fill_price: null,
  size: null,
  fee_usd: null,
  realized_pnl_usd: null,
  funding_settled_usd: null,
  returned_usd: null,
  decision_id: null,
  confirmed_at: new Date().toISOString(),
  position: null,
  chain: { signature: SIGNATURE, slot: 1, block_time: null, explorer_url: `https://solscan.io/tx/${SIGNATURE}` },
  ...over,
});

let calls;
const realConfirm = api.confirm;
beforeEach(() => {
  calls = { confirm: [], sent: [] };
  api.confirm = realConfirm;
});

/** Answers /tx/confirm from a list, repeating the last answer. */
function fakeConfirm(answers) {
  let i = 0;
  api.confirm = async (reference, signature) => {
    calls.confirm.push({ reference, signature });
    return answers[Math.min(i++, answers.length - 1)];
  };
}

const send = async (bytes) => {
  calls.sent.push(bytes);
  return SIGNATURE;
};

test("success: signs once, sends once, polls until confirmed", async () => {
  fakeConfirm([confirmed({ status: "pending" }), confirmed()]);
  const wallet = fakeWallet();
  const stages = [];
  const r = await execute(liveBuild(), wallet, { send, poll: FAST, onStage: (s) => stages.push(s) });
  assert.equal(r.status, "confirmed");
  assert.equal(wallet.signed.length, 1);
  assert.equal(calls.sent.length, 1);
  assert.deepEqual(stages, ["signing", "sending", "settling"]);
  assert.ok(calls.confirm.length >= 2);
  assert.ok(calls.confirm.every((c) => c.reference === "ref-1" && c.signature === SIGNATURE));
});

test("expired blockhash: nothing is signed or sent", async () => {
  fakeConfirm([confirmed()]);
  const wallet = fakeWallet();
  await assert.rejects(
    execute(liveBuild({ expires_at: new Date(Date.now() - 1000).toISOString() }), wallet, { send, poll: FAST }),
    (e) => e instanceof TradeError && e.code === "expired",
  );
  assert.equal(wallet.signed.length, 0);
  assert.equal(calls.sent.length, 0);
  assert.equal(calls.confirm.length, 0);
});

test("expired while the wallet was signing: not sent", async () => {
  fakeConfirm([confirmed()]);
  const wallet = fakeWallet();
  const build = liveBuild({ expires_at: new Date(Date.now() + 20).toISOString() });
  wallet.signTransaction = async (b64) => {
    wallet.signed.push(b64);
    await new Promise((r) => setTimeout(r, 40));
    return new Uint8Array([1]);
  };
  await assert.rejects(execute(build, wallet, { send, poll: FAST }), (e) => e instanceof TradeError && e.code === "expired");
  assert.equal(wallet.signed.length, 1);
  assert.equal(calls.sent.length, 0);
});

test("still pending: throws still_pending carrying the signature, after sending once", async () => {
  fakeConfirm([confirmed({ status: "pending", confirmed_at: null })]);
  const wallet = fakeWallet();
  await assert.rejects(
    execute(liveBuild(), wallet, { send, poll: FAST }),
    (e) => e instanceof TradeError && e.code === "still_pending" && e.message === SIGNATURE,
  );
  assert.equal(wallet.signed.length, 1);
  assert.equal(calls.sent.length, 1);
});

test("failed on chain: throws failed_on_chain with the explorer link", async () => {
  fakeConfirm([confirmed({ status: "failed" })]);
  await assert.rejects(
    execute(liveBuild(), fakeWallet(), { send, poll: FAST }),
    (e) => e instanceof TradeError && e.code === "failed_on_chain" && e.message.includes("solscan.io"),
  );
});

test("wrong wallet: refused before anything is signed", async () => {
  fakeConfirm([confirmed()]);
  const other = fakeWallet("AnotherWa11et11111111111111111111111111111111");
  await assert.rejects(execute(liveBuild(), other, { send, poll: FAST }), (e) => e instanceof TradeError && e.code === "wrong_wallet");
  assert.equal(other.signed.length, 0);
  assert.equal(calls.sent.length, 0);
  assert.equal(calls.confirm.length, 0);
});

test("practice wallet on a live transaction: needs Phantom", async () => {
  fakeConfirm([confirmed()]);
  const practice = { kind: "practice", address: WALLET_ADDRESS, signMessage: async () => new Uint8Array(64), disconnect: async () => {} };
  await assert.rejects(execute(liveBuild(), practice, { send }), (e) => e instanceof TradeError && e.code === "needs_phantom");
});

test("paper: confirms by reference, nothing signed or sent", async () => {
  fakeConfirm([confirmed({ simulated: true, adapter: "paper", chain: null })]);
  const wallet = fakeWallet();
  const r = await execute(liveBuild({ simulated: true, network: "paper", adapter: "paper", signers: [] }), wallet, { send });
  assert.equal(r.status, "confirmed");
  assert.equal(wallet.signed.length, 0);
  assert.equal(calls.sent.length, 0);
  assert.deepEqual(calls.confirm, [{ reference: "ref-1", signature: undefined }]);
});
