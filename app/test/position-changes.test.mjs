// Unit tests for reading "since you last checked" (src/api/positionChanges.ts) and
// the chart's candle selection helpers (src/lib/chartView.ts). No network.
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// the app imports without extensions ("./client"); let node find the .ts file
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

const P = await import("../src/api/positionChanges.ts");
const V = await import("../src/lib/chartView.ts");

const HOUR = 3_600_000;

test("a full answer is read as sent", () => {
  const r = P.toChanges({
    as_of: "2026-12-05T12:00:00Z",
    since: "2026-12-05T09:00:00Z",
    changed: true,
    rows: [
      { key: "mark", label: "Mark price", before: "$180.00", after: "$176.40", direction: "worse" },
      { key: "pnl", label: "P&L", before: "+$12.00", after: "−$4.10", direction: "worse", pnl: true },
    ],
    summary: "Price fell 2% and your position moved to a loss.",
    plan: [{ label: "SOL above $170", status: "met", detail: "Condition met" }],
  });
  assert.equal(r.changed, true);
  assert.equal(r.since, "2026-12-05T09:00:00Z");
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].pnl, false);
  assert.equal(r.rows[1].pnl, true);
  assert.equal(r.plan[0].status, "met");
});

test("bad rows and unknown values are dropped or made safe, never thrown", () => {
  const r = P.toChanges({
    changed: true,
    since: "not a time",
    rows: [{ label: "Funding" }, { key: "funding", label: "Funding", before: "0.01%", after: "0.03%", direction: "sideways" }, null],
    plan: [{ status: "met" }, { label: "Close below $150", status: "odd" }],
  });
  assert.equal(r.since, null);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].direction, "flat");
  assert.equal(r.plan.length, 1);
  assert.equal(r.plan[0].status, "manual");
  assert.equal(r.summary, "");
});

test("a P&L row is hidden-aware even without the flag", () => {
  const r = P.toChanges({ changed: true, since: null, rows: [{ key: "pnl", label: "P&L", before: "$1", after: "$2", direction: "better" }] });
  assert.equal(r.rows[0].pnl, true);
});

test("an answer that is not a changes answer reads as null", () => {
  assert.equal(P.toChanges(null), null);
  assert.equal(P.toChanges({ rows: [] }), null);
  assert.equal(P.toChanges([]), null);
});

test("time ago in plain words", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const ago = (ms) => P.timeAgo(new Date(now - ms).toISOString(), now);
  assert.equal(ago(20_000), "just now");
  assert.equal(ago(60_000), "1 minute ago");
  assert.equal(ago(45 * 60_000), "45 minutes ago");
  assert.equal(ago(HOUR), "1 hour ago");
  assert.equal(ago(3 * HOUR + 59 * 60_000), "3 hours ago");
  assert.equal(ago(26 * HOUR), "1 day ago");
  assert.equal(ago(20 * 24 * HOUR), "2 weeks ago");
  assert.equal(P.timeAgo(null, now), "");
  // a clock a little behind the server never reads "in the future"
  assert.equal(P.timeAgo(new Date(now + 5_000).toISOString(), now), "just now");
});

test("the candle under a point of the plot", () => {
  const ts = [0, HOUR, 2 * HOUR, 3 * HOUR];
  // view: 4 hours ending at 4h, plot 400pt wide: 100pt per candle
  assert.equal(V.candleAt(ts, 50, 400, 4 * HOUR, 4 * HOUR), 0);
  assert.equal(V.candleAt(ts, 150, 400, 4 * HOUR, 4 * HOUR), 1);
  assert.equal(V.candleAt(ts, 399, 400, 4 * HOUR, 4 * HOUR), 3);
  assert.equal(V.candleAt(ts, 0, 400, 4 * HOUR, 4 * HOUR), 0);
  assert.equal(V.candleAt([], 10, 400, 4 * HOUR, 4 * HOUR), -1);
  assert.equal(V.candleIndexAt(ts, 2 * HOUR), 2);
  assert.equal(V.candleIndexAt(ts, 2 * HOUR + 1), -1);
});

test("a candle's window runs from its open to its close", () => {
  const open = Date.parse("2026-12-05T08:00:00Z");
  assert.deepEqual(V.candleWindow(open, "4h"), { interval: "4h", from: "2026-12-05T08:00:00.000Z", to: "2026-12-05T12:00:00.000Z" });
  assert.deepEqual(V.candleWindow(open, "15m").to, "2026-12-05T08:15:00.000Z");
});
