// Unit tests for history read back to the trader: How you trade, the weekly
// reflection and a trade's replay (src/api/fingerprint.ts, src/api/replay.ts). No network.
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

const F = await import("../src/api/fingerprint.ts");
const R = await import("../src/api/replay.ts");

/* ------------------------------------------------------------------ fingerprint */

const fp = {
  as_of: "2026-12-05T12:00:00Z",
  period_days: 90,
  trades: 86,
  enough: true,
  stats: [
    { key: "avg_hold", label: "Average hold", value: "7h 40m" },
    { key: "avg_win", label: "Average win", value: "+$42.10", pnl: true },
    { key: "bad", label: "", value: "x" },
    { key: "bad2", label: "Fees" },
  ],
  patterns: [
    { id: "a", text: "You held losing trades 2.1× longer than winning ones.", sample: "86 trades, 90 days" },
    { id: "b", text: "No sample here." },
    { id: "c", text: "3", sample: "s" },
    { id: "d", text: "4", sample: "s" },
    { id: "e", text: "5", sample: "s" },
    { id: "f", text: "6", sample: "s" },
  ],
  hidden: false,
};

test("toFingerprint keeps readable stats, marks money rows, drops patterns without a sample and keeps at most four", () => {
  const f = F.toFingerprint(fp);
  assert.equal(f.trades, 86);
  assert.equal(f.period_days, 90);
  assert.deepEqual(f.stats.map((s) => [s.key, s.pnl]), [["avg_hold", false], ["avg_win", true]]);
  assert.deepEqual(f.patterns.map((p) => p.id), ["a", "c", "d", "e"]);
});

test("toFingerprint under the minimum sample shows no figures, whatever came", () => {
  const f = F.toFingerprint({ ...fp, trades: 3, enough: false });
  assert.equal(f.enough, false);
  assert.equal(f.trades, 3);
  assert.deepEqual(f.stats, []);
  assert.deepEqual(f.patterns, []);
});

test("toFingerprint is null for something that is not one", () => {
  assert.equal(F.toFingerprint(null), null);
  assert.equal(F.toFingerprint({ error: { code: "not_found" } }), null);
  assert.equal(F.toFingerprint({ trades: 4 }), null);
});

/* ------------------------------------------------------------------ reflection */

const refl = {
  trades: 12,
  plans: 5,
  net_usd: -84.2,
  costs_usd: 23.6,
  curve: [{ day: "2026-12-01", cumulative_usd: 0 }, { day: "2026-12-02", cumulative_usd: "x" }, { day: "2026-12-03", cumulative_usd: -84.2 }],
  consistent: "You wrote a plan before 5 of your 12 trades.",
  review: "",
  question: null,
};

test("toReflection finds the reflection on the answer, the digest or its data", () => {
  for (const raw of [{ reflection: refl }, { digest: { reflection: refl } }, { digest: { data: { reflection: refl } } }]) {
    const r = F.toReflection(raw);
    assert.equal(r.trades, 12);
    assert.equal(r.plans, 5);
    assert.equal(r.curve.length, 2);
    assert.equal(r.consistent, refl.consistent);
    assert.equal(r.review, null);
    assert.equal(r.question, null);
  }
});

test("toReflection is null when there is none", () => {
  assert.equal(F.toReflection({ digest: { data: {} } }), null);
  assert.equal(F.toReflection({ reflection: null }), null);
  assert.equal(F.toReflection(undefined), null);
});

test("curveGeometry always takes in zero and ends at the last value", () => {
  const g = F.curveGeometry([10, 20, 30], 100, 50, 5);
  // all above zero: zero sits on the bottom edge of the padded plot
  assert.equal(g.zeroY, 45);
  assert.equal(g.last.x, 100);
  assert.equal(g.last.y, 5);
  assert.ok(g.path.startsWith("M0.0 "));
  assert.equal(F.curveGeometry([1], 100, 50), null);
  assert.equal(F.curveGeometry([1, 2], 0, 50), null);
});

/* ------------------------------------------------------------------ replay */

const t0 = Date.parse("2026-12-04T00:00:00Z");
const H = 3600_000;
const candles = [100, 102, 104, 103, 101].map((c, i) => ({ t: new Date(t0 + i * H).toISOString(), o: c - 1, h: c + 1, l: c - 2, c }));
const rep = {
  as_of: "2026-12-05T00:00:00Z",
  market: "SOL",
  side: "long",
  interval: "1h",
  candles: [...candles, { t: "nope", o: 1, h: 1, l: 1, c: 1 }, { t: candles[0].t, o: 1, h: 0, l: 2, c: 1 }],
  markers: [
    { at: new Date(t0 + 3 * H).toISOString(), price: 103, kind: "closed", title: "Closed" },
    { at: new Date(t0 + H).toISOString(), price: 102, kind: "opened", title: "Opened" },
    { at: new Date(t0 + 2 * H).toISOString(), price: null, kind: "weird", title: "Alert" },
  ],
  lines: [{ label: "Entry", price: 102 }, { label: "Liquidation", price: 50 }, { label: "Bad", price: -1 }],
  facts: [{ label: "Funding paid", value: "$0.42" }, { label: "Best point", value: "+$3.10", pnl: true }, { label: "Empty" }],
};

test("toReplay reads candles, sorts markers, keeps valid lines and facts", () => {
  const r = R.toReplay(rep);
  assert.equal(r.candles.length, 5);
  assert.equal(r.iv, H);
  assert.deepEqual(r.markers.map((m) => m.kind), ["opened", "alert", "closed"]);
  assert.deepEqual(r.lines.map((l) => l.label), ["Entry", "Liquidation"]);
  assert.deepEqual(r.facts.map((f) => [f.label, f.pnl]), [["Funding paid", false], ["Best point", true]]);
});

test("toReplay is null with fewer than two candles, and guesses the interval from the gaps", () => {
  assert.equal(R.toReplay({ ...rep, candles: candles.slice(0, 1) }), null);
  assert.equal(R.toReplay(null), null);
  assert.equal(R.toReplay({ ...rep, interval: "7m" }).iv, H);
});

test("replayScale fits the path and near levels, leaves a far one off the plot", () => {
  const r = R.toReplay(rep);
  const s = R.replayScale(r, 200, 100);
  assert.ok(s.inside(102));
  assert.equal(s.inside(50), false);
  assert.equal(s.x(s.left), 0);
  assert.equal(s.x(s.right), 200);
  assert.ok(s.y(s.hi) === 0 && s.y(s.lo) === 100);
  // a near level (just under the lows) is taken in
  const s2 = R.replayScale({ ...r, lines: [{ label: "Your line", price: 97 }] }, 200, 100);
  assert.ok(s2.inside(97));
  assert.ok(R.closePath(r, s).startsWith("M"));
});

test("candlePaths splits up and down candles into bodies and wicks; thin slots get bars, no wicks", () => {
  const r = R.toReplay(rep);
  const wide = R.candlePaths(r, R.replayScale(r, 200, 100));
  // every fixture candle closes above its open
  assert.equal(wide.downBody, "");
  assert.equal((wide.upBody.match(/M/g) ?? []).length, 5);
  assert.equal((wide.upWick.match(/M/g) ?? []).length, 5);
  const down = R.candlePaths({ ...r, candles: [{ ...r.candles[0], o: 105, c: 100 }] }, R.replayScale(r, 200, 100));
  assert.ok(down.downBody && down.downWick && !down.upBody);
  const thin = R.candlePaths(r, R.replayScale(r, 10, 100));
  assert.equal(thin.upWick, "");
  assert.equal((thin.upBody.match(/M/g) ?? []).length, 5);
});

test("markerWord says Entry and Exit; other kinds keep their title", () => {
  const w = { opened: "Entry", added: "Added", reduced: "Reduced", closed: "Exit" };
  assert.equal(R.markerWord({ kind: "opened", title: "Opened" }, w), "Entry");
  assert.equal(R.markerWord({ kind: "closed", title: "Closed" }, w), "Exit");
  assert.equal(R.markerWord({ kind: "alert", title: "Liquidation alert" }, w), "Liquidation alert");
});

test("markerLabels keeps labels apart, inside the plot, entry and exit first", () => {
  const out = R.markerLabels(
    [
      { x: 2, w: 30, ends: true },
      { x: 20, w: 30, ends: false },
      { x: 198, w: 30, ends: true },
    ],
    200,
  );
  assert.equal(out[0], 0);
  assert.equal(out[1], null);
  assert.equal(out[2], 170);
});
