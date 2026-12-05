// Unit tests for opening the order screen with the agent's figures (src/lib/orderPrefill.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// the app imports without extensions ("./trading"); let node find the .ts file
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

const P = await import("../src/lib/orderPrefill.ts");

test("no params: the screen behaves as before (long, no figures)", () => {
  assert.deepEqual(P.readOrderPrefill({}), { side: "crest", leverage: null, margin: null });
  assert.deepEqual(P.readOrderPrefill({ side: "short" }), { side: "trough", leverage: null, margin: null });
  assert.equal(P.readOrderPrefill({ side: "trough" }).side, "trough");
  assert.equal(P.readOrderPrefill({ side: "sideways" }).side, "crest");
});

test("leverage is a whole number from 1 to 20", () => {
  assert.equal(P.clampLeverage("3"), 3);
  assert.equal(P.clampLeverage("2.6"), 3);
  assert.equal(P.clampLeverage("50"), 20);
  assert.equal(P.clampLeverage("0.4"), 1);
  for (const v of ["0", "-2", "abc", "", undefined, null, Number.NaN]) assert.equal(P.clampLeverage(v), null);
});

test("margin keeps two decimals at most and fits the pad", () => {
  assert.equal(P.clampMargin("250"), "250");
  assert.equal(P.clampMargin("12.5"), "12.5");
  assert.equal(P.clampMargin(12.5), "12.5");
  assert.equal(P.clampMargin("10.129"), "10.12");
  assert.equal(P.clampMargin(100.0), "100");
  assert.equal(P.clampMargin("99999999999"), "9999999.99");
  for (const v of ["0", "0.001", "-5", "1e400", "abc", "", undefined]) assert.equal(P.clampMargin(v), null);
});

test("route params from a drafted order carry only the figures that are there", () => {
  assert.deepEqual(P.draftOrderParams({ symbol: "SOL", side: "short", leverage: 3, margin_usd: 50 }), { symbol: "SOL", side: "short", leverage: "3", margin: "50" });
  assert.deepEqual(P.draftOrderParams({ symbol: "BTC", side: "long", leverage: null, margin_usd: null }), { symbol: "BTC", side: "long" });
  assert.deepEqual(P.draftOrderParams({ symbol: "BTC", side: "long", leverage: 40, margin_usd: 12.345 }), { symbol: "BTC", side: "long", leverage: "20", margin: "12.34" });
});

test("a drafted order read back by the order route", () => {
  const params = P.draftOrderParams({ symbol: "ETH", side: "short", leverage: 5, margin_usd: 75.5 });
  assert.deepEqual(P.readOrderPrefill(params), { side: "trough", leverage: 5, margin: "75.5" });
  // expo-router can hand an array for a repeated param: the first value is used
  assert.deepEqual(P.readOrderPrefill({ side: ["short"], leverage: ["4"], margin: ["10"] }), { side: "trough", leverage: 4, margin: "10" });
});
