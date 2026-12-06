// Unit tests for the order screen's layout maths and the one-tap plan (src/lib/orderFlow.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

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

const F = await import("../src/lib/orderFlow.ts");

test("layout: the regions always add up to the height, keys never under 44", () => {
  for (let h = 300; h <= 1000; h += 7) {
    const l = F.orderLayout(h);
    assert.ok(l.keyH >= 44 && l.keyH <= 60, `keyH ${l.keyH} at ${h}`);
    assert.equal(l.bottomH, F.bottomFor(l.keyH));
    assert.ok(l.topH >= F.LAYOUT.topMin, `topH ${l.topH} at ${h}`);
    if (!l.scroll) assert.equal(l.topH + l.bottomH, h);
    assert.ok(l.amountSize >= 40 && l.amountSize <= 66);
  }
});

test("layout: a small phone in a modal card fits without scrolling; a tall one gets roomy keys", () => {
  // 375x667 as an iOS modal card: about 667 - 10 card offset - 56 header - 12 bottom
  const se = F.orderLayout(589);
  assert.equal(se.scroll, false);
  assert.equal(se.keyH, 44);
  // 402x874 modal card, home indicator below
  const pro = F.orderLayout(874 - 60 - 56 - 34);
  assert.equal(pro.scroll, false);
  assert.ok(pro.keyH > 50);
  assert.ok(pro.amountSize >= 60);
  // only a very short window scrolls
  assert.equal(F.orderLayout(500).scroll, true);
});

test("amountFont steps down for long amounts", () => {
  assert.equal(F.amountFont(66, 3), 66);
  assert.ok(F.amountFont(66, 7) < 66);
  assert.ok(F.amountFont(66, 10) < F.amountFont(66, 7));
});

test("quick plan: price lines from the real entry, against the side", () => {
  const long = { market: "SOL", side: "long", entry_price: 150 };
  const short = { market: "SOL", side: "short", entry_price: 150 };
  assert.equal(F.againstPrice(long, 0.05), 142.5);
  assert.equal(F.againstPrice(short, 0.1), 165);
  const fmt = (v) => `$${v.toFixed(2)}`;
  const p = F.quickPlan("move5", long, fmt);
  assert.deepEqual(p.invalidations, [{ type: "price_level", params: { price: 142.5, direction: "below" } }]);
  assert.equal(p.reasoning, "Long SOL from $150.00. I'm wrong if SOL falls to $142.50.");
  const q = F.quickPlan("move10", short, fmt);
  assert.deepEqual(q.invalidations, [{ type: "price_level", params: { price: 165, direction: "above" } }]);
  assert.match(q.reasoning, /^Short SOL from \$150\.00\. I'm wrong if SOL rises to \$165\.00\.$/);
  const w = F.quickPlan("week", long, fmt);
  assert.deepEqual(w.invalidations, [{ type: "time_elapsed", params: { hours: 168 } }]);
  assert.ok(w.reasoning.length > 0);
  assert.equal(w.horizon, null);
});

test("quick figure: a price, or the day a week out", () => {
  const long = { market: "SOL", side: "long", entry_price: 200 };
  assert.deepEqual(F.quickFigure("move10", long, new Date(2026, 11, 5)), { price: 180, day: null });
  assert.deepEqual(F.quickFigure("week", long, new Date(2026, 11, 5)), { price: null, day: "Dec 12" });
});
