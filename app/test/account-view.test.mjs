// Unit tests for the You, Wallet and Settings helpers (src/lib/accountView.ts).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";

const A = await import("../src/lib/accountView.ts");

test("maintenance margin used is 1 minus margin health, clamped, null when unknown", () => {
  assert.equal(A.maintenanceUsed(0.53).toFixed(2), "0.47");
  assert.equal(A.maintenanceUsed(1), 0);
  assert.equal(A.maintenanceUsed(0), 1);
  assert.equal(A.maintenanceUsed(-0.2), 1);
  assert.equal(A.maintenanceUsed(null), null);
  assert.equal(A.maintenanceUsed(undefined), null);
  assert.equal(A.maintenanceUsed(Number.NaN), null);
});

test("the venue's risk tier sets the tone, with no thresholds of our own", () => {
  assert.equal(A.riskTierLevel("safe"), "ok");
  assert.equal(A.riskTierLevel(null), "ok");
  assert.equal(A.riskTierLevel("atRisk"), "warn");
  assert.equal(A.riskTierLevel("cancellable"), "warn");
  assert.equal(A.riskTierLevel("liquidatable"), "critical");
  assert.equal(A.riskTierLevel("highRisk"), "critical");
});

test("the wallet identity line shows only when the figures add up to the cent", () => {
  // the recorded live wallet: 2.88 + 41.13 = 44.01, unrealized already inside the account value
  assert.equal(A.walletIdentity({ available: 2.88, margin: 41.13, unrealized: -1.7, equity: 44.01 }), "exact");
  // practice: cash + margin + unrealized = equity
  assert.equal(A.walletIdentity({ available: 9000, margin: 1000, unrealized: -25.5, equity: 9974.5 }), "withPnl");
  // funding or a venue discount in the way: no line
  assert.equal(A.walletIdentity({ available: 9000, margin: 1000, unrealized: -25.5, equity: 9970 }), null);
  // a hidden figure: no line
  assert.equal(A.walletIdentity({ available: null, margin: 1000, unrealized: 0, equity: 1000 }), null);
});

test("sigma frequency on a bell curve, rounded to friendly numbers", () => {
  assert.deepEqual(A.sigmaFrequency(1), { days: 3 });
  assert.deepEqual(A.sigmaFrequency(1.5), { days: 7 });
  assert.deepEqual(A.sigmaFrequency(2), { days: 20 });
  assert.deepEqual(A.sigmaFrequency(2.5), { days: 80 });
  assert.deepEqual(A.sigmaFrequency(3), { days: 370 });
  assert.deepEqual(A.sigmaFrequency(3.5), { years: 6 });
  assert.deepEqual(A.sigmaFrequency(4), { years: 45 });
});

test("the second liquidation alert stays closer to liquidation than the first", () => {
  const l = A.liqLimits(15, 7);
  assert.deepEqual(l.warn, { min: 8, max: 50 });
  assert.deepEqual(l.critical, { min: 1, max: 14 });
  // never past the base limits
  assert.deepEqual(A.liqLimits(50, 1).critical, { min: 1, max: 30 });
  assert.deepEqual(A.liqLimits(50, 1).warn, { min: 2, max: 50 });
});

test("ordinals for percentiles", () => {
  assert.equal(A.ordinal(90), "90th");
  assert.equal(A.ordinal(51), "51st");
  assert.equal(A.ordinal(92), "92nd");
  assert.equal(A.ordinal(53), "53rd");
  assert.equal(A.ordinal(11), "11th");
  assert.equal(A.ordinal(13), "13th");
});

test("the performance figure says only what is known", () => {
  assert.equal(A.performanceState({ hidden: true, total: 5, openPnl: 1, openCount: 1 }), "hidden");
  assert.equal(A.performanceState({ hidden: false, total: -12.5, openPnl: null, openCount: 0 }), "total");
  // a live account: no starting balance, one open position
  assert.equal(A.performanceState({ hidden: false, total: null, openPnl: -1.7, openCount: 1 }), "openOnly");
  assert.equal(A.performanceState({ hidden: false, total: null, openPnl: 0, openCount: 0 }), "noHistory");
});
