// Unit tests for the chart's round price guides (src/lib/ticks.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";

const T = await import("../src/lib/ticks.ts");

test("steps are 1, 2, 2.5 or 5 times a power of ten", () => {
  assert.equal(T.niceStep(1, 4), 0.25);
  assert.equal(T.niceStep(0.0158, 4), 0.005);
  assert.equal(T.niceStep(700, 4), 200);
  assert.equal(T.niceStep(400, 4), 100);
  assert.equal(T.niceStep(0.3, 3), 0.1);
  assert.equal(T.niceStep(0, 4), 0);
});

test("a sub-dollar range gets round guides, not $0.1883 and $0.1725", () => {
  const t = T.niceTicks(0.1702, 0.1906);
  assert.deepEqual(t.values, [0.175, 0.18, 0.185, 0.19]);
  assert.equal(t.decimals, 3);
});

test("a large price gets whole-number guides", () => {
  const t = T.niceTicks(96_120, 96_830);
  assert.deepEqual(t.values, [96_200, 96_400, 96_600, 96_800]);
  assert.equal(t.decimals, 0);
});

test("2.5 steps keep the extra decimal", () => {
  const t = T.niceTicks(1.003, 1.093);
  assert.equal(t.step, 0.025);
  assert.equal(t.decimals, 3);
  assert.deepEqual(t.values, [1.025, 1.05, 1.075]);
});

test("tiny prices", () => {
  const t = T.niceTicks(0.00002301, 0.00002389);
  assert.ok(t.values.length >= 2 && t.values.length <= 5);
  for (const v of t.values) assert.ok(v >= 0.00002301 && v <= 0.00002389);
  assert.equal(t.decimals, 8);
});

test("every guide sits inside the range, two to five of them", () => {
  for (const [lo, hi] of [[0.5, 0.52], [142.1, 151.7], [2.11, 2.13], [10, 10.001], [3000, 3600]]) {
    const t = T.niceTicks(lo, hi);
    assert.ok(t.values.length >= 2 && t.values.length <= 5, `${lo}..${hi}: ${t.values}`);
    for (const v of t.values) assert.ok(v >= lo && v <= hi, `${v} outside ${lo}..${hi}`);
  }
});

test("an empty or broken range gives no guides", () => {
  assert.deepEqual(T.niceTicks(5, 5).values, []);
  assert.deepEqual(T.niceTicks(NaN, 1).values, []);
});

test("decimals for a step", () => {
  assert.equal(T.stepDecimals(50), 0);
  assert.equal(T.stepDecimals(0.005), 3);
  assert.equal(T.stepDecimals(0.0025), 4);
  assert.equal(T.stepDecimals(0.1), 1);
});
