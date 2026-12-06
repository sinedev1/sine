// Unit tests for the chart's price-tag layout (src/lib/chartView.ts layoutLabels, tagWidth, gutterWidth).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";

const V = await import("../src/lib/chartView.ts");

const box = (id, y, priority, h = 20) => ({ id, y, h, priority });
const noOverlap = (items, ys, gap) => {
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      if (ys[i] === null || ys[j] === null) continue;
      assert.ok(Math.abs(ys[i] - ys[j]) >= (items[i].h + items[j].h) / 2 + gap - 0.01, `${items[i].id} and ${items[j].id} overlap`);
    }
};

test("tags far apart stay on their lines", () => {
  const items = [box("liq", 200, 4), box("now", 100, 3), box("entry", 50, 2)];
  assert.deepEqual(V.layoutLabels(items, 12, 300), [200, 100, 50]);
});

test("the frame f_060 case: price, entry and liquidation within a few points never overlap", () => {
  // entry 59.46, now 59.32, liquidation 57.98 on a $55-$90 plot ~ a few points apart
  const items = [box("now", 284, 3), box("entry", 283, 2), box("liq", 290, 4)];
  const ys = V.layoutLabels(items, 12, 400, 5);
  noOverlap(items, ys, 5);
  assert.equal(ys[2], 290, "liquidation keeps its true place");
  assert.ok(ys.every((y) => y !== null));
});

test("priority: liquidation, then the price now, then entry, then plan lines keep their places", () => {
  const items = [box("plan", 100, 1), box("entry", 100, 2), box("now", 100, 3), box("liq", 100, 4)];
  const ys = V.layoutLabels(items, 0, 400, 5);
  assert.equal(ys[3], 100);
  assert.ok(Math.abs(ys[2] - 100) === 25, "now moves one tag away");
  assert.ok(Math.abs(ys[1] - 100) === 25 && ys[1] !== ys[2], "entry takes the other side");
  assert.equal(Math.abs(ys[0] - 100), 50, "the plan line goes furthest");
  noOverlap(items, ys, 5);
});

test("tags stay inside the plot, pushed in from the edges", () => {
  const items = [box("liq", 2, 4), box("now", 5, 3)];
  const ys = V.layoutLabels(items, 12, 300, 5);
  assert.equal(ys[0], 22);
  assert.equal(ys[1], 47);
  for (const y of ys) assert.ok(y - 10 >= 12 && y + 10 <= 300);
  const low = V.layoutLabels([box("liq", 299, 4), box("entry", 310, 2)], 12, 300, 5);
  assert.equal(low[0], 290);
  assert.equal(low[1], 265);
});

test("a tag with no room left is dropped, never drawn on top of another", () => {
  const items = [box("a", 20, 4), box("b", 20, 3), box("c", 20, 2)];
  const ys = V.layoutLabels(items, 0, 50, 5);
  assert.deepEqual(ys, [20, null, null]);
});

test("many tags in a cluster are spread with the gap between every pair", () => {
  const items = Array.from({ length: 6 }, (_, i) => box(`l${i}`, 150 + i, 6 - i));
  const ys = V.layoutLabels(items, 0, 400, 6);
  noOverlap(items, ys, 6);
  assert.ok(ys.every((y) => y !== null));
});

test("the gutter fits the widest tag, never narrower than a thumb", () => {
  assert.equal(V.gutterWidth([]), 60);
  const w = V.tagWidth("Entry $59.46");
  assert.ok(w > 80 && w < 100);
  assert.equal(V.gutterWidth([w]), w + 4);
  assert.ok(V.tagWidth("Entry $43,718.00") > V.tagWidth("Entry $59.46"));
  assert.equal(V.gutterWidth([500]), 132);
});
