// Unit tests for reading a trade's debrief and story (src/api/debrief.ts). No network.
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

const D = await import("../src/api/debrief.ts");

const full = {
  as_of: "2026-12-05T12:00:00Z",
  market: "SOL",
  side: "long",
  leverage: 10,
  net_usd: 12.4,
  gross_usd: 14.1,
  fees_usd: 1.2,
  funding_usd: -0.5,
  result_quality: "estimate",
  held: "6h 24m",
  entry_price: 142.1,
  exit_price: 144.0,
  plan: { text: "Breakout above the range", playbook: "Breakout continuation" },
  what_happened: "You closed while your line at $138.00 had not been reached.",
  process: [
    { label: "Size matched your rule", kept: true },
    { label: "Closed before your line was hit", kept: false },
    { label: "Held for your horizon", kept: null },
  ],
  reason: "Took profit",
  events: [
    { at: "2026-12-05T09:36:00Z", kind: "closed", title: "Closed", detail: "Up $12.40", price: 144 },
    { at: "2026-12-04T15:12:00Z", kind: "opened", title: "Opened Long 10×", detail: "At $142.10", price: 142.1 },
  ],
};

test("a full debrief is read as sent, the story oldest first", () => {
  const d = D.toDebrief(full);
  assert.equal(d.market, "SOL");
  assert.equal(d.side, "long");
  assert.equal(d.result_quality, "estimate");
  assert.deepEqual(d.plan, { text: "Breakout above the range", playbook: "Breakout continuation" });
  assert.deepEqual(d.process.map((p) => p.kept), [true, false, null]);
  assert.deepEqual(d.events.map((e) => e.kind), ["opened", "closed"]);
  assert.equal(d.events[0].price, 142.1);
  assert.equal(d.hidden, false);
});

test("not a debrief: null", () => {
  assert.equal(D.toDebrief(null), null);
  assert.equal(D.toDebrief({ error: { code: "not_found" } }), null);
  assert.equal(D.toDebrief({ market: "SOL", side: "sideways" }), null);
});

test("a result without a figure is unknown, whatever the label says", () => {
  const d = D.toDebrief({ ...full, net_usd: null, result_quality: "exact" });
  assert.equal(d.result_quality, "unknown");
  assert.equal(D.toDebrief({ ...full, result_quality: "guess" }).result_quality, "unknown");
});

test("bad parts are dropped, not fatal", () => {
  const d = D.toDebrief({
    ...full,
    gross_usd: "14",
    plan: { text: "  " },
    process: [{ label: "" }, { kept: true }, "x", { label: "Ok", kept: "yes" }],
    events: [{ at: "not a time", title: "x" }, { at: "2026-12-04T15:12:00Z", title: "" }, { at: "2026-12-04T15:12:00Z", title: "Moved", kind: "jump" }],
  });
  assert.equal(d.gross_usd, null);
  assert.equal(d.plan, null);
  assert.deepEqual(d.process, [{ label: "Ok", kept: null }]);
  assert.equal(d.events.length, 1);
  assert.equal(d.events[0].kind, "alert");
  assert.equal(d.events[0].detail, null);
});

test("event times name the year only when it is not this year's", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  assert.ok(!D.eventTimeText("2026-12-04T15:12:00Z", now).includes("2026"));
  assert.ok(D.eventTimeText("2025-12-04T15:12:00Z", now).includes("2025"));
  assert.equal(D.eventTimeText("nope", now), "");
});

test("results may sit in a reduce or the close: those are the kinds hidden with P&L", () => {
  assert.deepEqual([...D.RESULT_KINDS].sort(), ["closed", "reduced"]);
});
