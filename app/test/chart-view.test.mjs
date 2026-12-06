// Unit tests for the market chart's view logic (src/lib/chartView.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.TZ = "UTC"; // time labels are local time; pin it for the test
const V = await import("../src/lib/chartView.ts");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test("zooming out past thin candles steps up one interval at a time", () => {
  // 330pt plot: 165 candles at 2pt each
  assert.equal(V.intervalForSpan(160 * 15 * MIN, "15m", 330, 200), "15m");
  assert.equal(V.intervalForSpan(170 * 15 * MIN, "15m", 330, 200), "1h");
  assert.equal(V.intervalForSpan(170 * HOUR, "1h", 330, 200), "4h");
  assert.equal(V.intervalForSpan(170 * 4 * HOUR, "4h", 330, 200), "1d");
  assert.equal(V.intervalForSpan(400 * DAY, "1d", 330, 200), "1d"); // nothing larger
});

test("a wide jump steps over several intervals", () => {
  assert.equal(V.intervalForSpan(20 * DAY, "1m", 330, 200), "4h");
});

test("zooming past the loaded data steps up even when candles are wide", () => {
  // a young pool: only 40 1h candles; 60 hours does not fit
  assert.equal(V.intervalForSpan(60 * HOUR, "1h", 330, 40), "4h");
  assert.equal(V.intervalForSpan(30 * HOUR, "1h", 330, 40), "1h");
});

test("zooming in steps down once the smaller interval shows 60 candles or fewer", () => {
  assert.equal(V.intervalForSpan(16 * HOUR, "1h", 330, 200), "1h");
  assert.equal(V.intervalForSpan(15 * HOUR, "1h", 330, 200), "15m");
  assert.equal(V.intervalForSpan(40 * MIN, "1h", 330, 200), "1m");
});

test("no flapping: the interval chosen on the way up is stable there", () => {
  for (const [from, plotW] of [["1m", 330], ["5m", 330], ["15m", 330], ["1h", 330], ["4h", 330], ["15m", 200]]) {
    const i = V.INTERVAL_ORDER.indexOf(from);
    const cap = Math.min(plotW / V.MIN_SLOT_PX, 200);
    const span = (cap + 1) * V.INTERVAL_MS[from];
    const up = V.intervalForSpan(span, from, plotW, 200);
    assert.equal(up, V.INTERVAL_ORDER[i + 1], `${from} up`);
    assert.equal(V.intervalForSpan(span, up, plotW, 200), up, `${from} stays at ${up}`);
  }
});

test("the view stays on the data: oldest candle at the left edge at most, some room on the right", () => {
  const start = 0;
  const end = 100 * HOUR;
  const span = 10 * HOUR;
  assert.equal(V.clampRight(-5 * HOUR, span, start, end), start + span);
  assert.equal(V.clampRight(50 * HOUR, span, start, end), 50 * HOUR);
  assert.equal(V.clampRight(500 * HOUR, span, start, end), end + span * V.FUTURE_SHARE);
  // less data than the span: the data sits to the right
  assert.equal(V.clampRight(0, 300 * HOUR, start, end), end);
});

test("span limits", () => {
  assert.equal(V.clampSpan(1000, "1m", 0, HOUR), V.MIN_SPAN);
  assert.equal(V.clampSpan(10_000 * DAY, "1h", 0, 100 * HOUR), 200 * DAY);
  // on daily candles, no wider than the loaded data allows
  assert.equal(V.clampSpan(10_000 * DAY, "1d", 0, 100 * DAY), 115 * DAY);
});

test("auto-fit covers the visible candles only, with padding", () => {
  const ts = [0, 1, 2, 3, 4].map((i) => i * HOUR);
  const lows = [10, 20, 30, 40, 50];
  const highs = [15, 25, 35, 45, 55];
  const [lo, hi] = V.fitY(ts, lows, highs, HOUR, 1.5 * HOUR, 3 * HOUR, null, 0.1);
  // candles 1 and 2 touch [1.5h, 3h]: 20..35, range 15, pad 1.5
  assert.equal(lo, 18.5);
  assert.equal(hi, 36.5);
  // the live price counts only with the newest candle on screen
  assert.deepEqual(V.fitY(ts, lows, highs, HOUR, 1.5 * HOUR, 3 * HOUR, 999, 0), [20, 35]);
  assert.deepEqual(V.fitY(ts, lows, highs, HOUR, 3.5 * HOUR, 6 * HOUR, 60, 0), [40, 60]);
  assert.equal(V.fitY(ts, lows, highs, HOUR, 10 * HOUR, 12 * HOUR, null), null);
});

test("price scale stretches about its middle", () => {
  assert.deepEqual(V.scaleRange(90, 110, 2), [80, 120]);
  assert.deepEqual(V.scaleRange(90, 110, 0.5), [95, 105]);
});

test("range pills follow the span", () => {
  assert.equal(V.rangeForSpan(DAY), "1D");
  assert.equal(V.rangeForSpan(20 * HOUR), "1D");
  assert.equal(V.rangeForSpan(6 * DAY), "1W");
  assert.equal(V.rangeForSpan(100 * DAY), "3M");
  assert.equal(V.rangeForSpan(3 * DAY), null);
  assert.equal(V.rangeForSpan(HOUR), null);
});

test("every range preset fits in the candles the API serves and stays put on a small phone", () => {
  for (const r of V.RANGES) {
    assert.ok(r.ms / V.INTERVAL_MS[r.interval] <= V.CANDLE_LIMIT_MAX, r.id);
    // a 300pt plot: tapping a preset must not trip the automatic switch
    assert.equal(V.intervalForSpan(r.ms, r.interval, 300, 200), r.interval, r.id);
  }
  assert.equal(V.defaultSpanFor("4h"), 7 * DAY);
  assert.equal(V.defaultSpanFor("1m"), 80 * MIN);
});

test("span labels", () => {
  assert.equal(V.spanLabel(45 * MIN), "45m");
  assert.equal(V.spanLabel(DAY), "24h");
  assert.equal(V.spanLabel(7 * DAY), "7d");
  assert.equal(V.spanLabel(90 * DAY), "3mo");
});

test("visible change uses only candles on screen", () => {
  const candles = [0, 1, 2, 3].map((i) => ({ t: i * HOUR, o: 100 + i * 10, c: 105 + i * 10 }));
  const ch = V.visibleChange(candles, HOUR, HOUR, 3 * HOUR);
  // candles 1 and 2 (middles at 1.5h and 2.5h): 110 -> 125
  assert.equal(ch.pct, ((125 - 110) / 110) * 100);
  assert.equal(ch.span, 2 * HOUR);
  assert.equal(V.visibleChange(candles, HOUR, 0, HOUR), null);
});

test("time labels: clock times when zoomed in, the date at midnight", () => {
  const day = Date.UTC(2026, 11, 5);
  const ticks = V.timeTicks(day - 3 * HOUR, day + 3 * HOUR, 330);
  assert.ok(ticks.length >= 3 && ticks.length <= 6, JSON.stringify(ticks));
  assert.ok(ticks.some((t) => t.label === "Dec 5" && t.major));
  assert.ok(ticks.some((t) => t.label === "2 AM" || t.label === "1 AM" || t.label === "3 AM"));
  for (let i = 1; i < ticks.length; i++) assert.ok(((ticks[i].t - ticks[i - 1].t) / (6 * HOUR)) * 330 >= 64);
});

test("time labels: day numbers, the month name on the 1st", () => {
  const ticks = V.timeTicks(Date.UTC(2026, 9, 20), Date.UTC(2026, 10, 12), 330);
  assert.ok(ticks.some((t) => t.label === "Nov" && t.major), JSON.stringify(ticks));
  assert.ok(ticks.every((t) => t.label === "Nov" || /^\d+$/.test(t.label)));
});

test("time labels: month names when zoomed out, the year in January", () => {
  const ticks = V.timeTicks(Date.UTC(2026, 5, 1), Date.UTC(2027, 1, 15), 330);
  const labels = ticks.map((t) => t.label);
  assert.ok(labels.includes("2027"), labels.join(","));
  assert.ok(labels.every((l) => /^[A-Z][a-z]{2}$/.test(l) || l === "2027"));
});
