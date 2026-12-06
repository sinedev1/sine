// Unit tests for the position sums on the market screen (src/lib/positionFigures.ts).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";

const P = await import("../src/lib/positionFigures.ts");
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("a long pays funding when the rate is positive (the audit's example)", () => {
  const e = P.fundingEstimate(1000, 0.0012, 1, "long");
  close(e.perHour, 0.012);
  close(e.perDay, 0.288);
});

test("a short is paid when the rate is positive, and pays when it is negative", () => {
  close(P.fundingEstimate(1000, 0.0012, 1, "short").perHour, -0.012);
  close(P.fundingEstimate(1000, -0.0012, 1, "short").perHour, 0.012);
  close(P.fundingEstimate(1000, -0.0012, 1, "long").perHour, -0.012);
});

test("a rate per 8 hours is spread over the hours", () => {
  const e = P.fundingEstimate(800, 0.01, 8, "long");
  close(e.perHour, 0.01);
  close(e.perDay, 0.24);
});

test("nothing is made up when a number is missing", () => {
  assert.equal(P.fundingEstimate(null, 0.001, 1, "long"), null);
  assert.equal(P.fundingEstimate(100, null, 1, "long"), null);
  assert.equal(P.fundingEstimate(100, 0.001, 0, "long"), null);
  assert.deepEqual(P.fundingEstimate(100, 0, 1, "short"), { perHour: 0, perDay: 0 });
});

test("near liquidation within the trader's warning distance", () => {
  assert.equal(P.nearLiquidation(2.3, 15), true);
  assert.equal(P.nearLiquidation(15, 15), true);
  assert.equal(P.nearLiquidation(20, 15), false);
  assert.equal(P.nearLiquidation(null, 15), false);
});
