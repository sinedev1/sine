// Unit tests for the agent's overview (src/api/overview.ts) and "Understand this trade"
// (src/api/orderPreview.ts, src/lib/orderFlow.ts): parsing, what Home shows, the scenario rows
// and whether the table fits open. No network.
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

const O = await import("../src/api/overview.ts");
const P = await import("../src/api/orderPreview.ts");
const F = await import("../src/lib/orderFlow.ts");

const item = (o = {}) => ({ id: "a", kind: "position_risk", tone: "warn", title: "Position risk", body: "SOL is 8.2% from liquidation.", action: null, ...o });

test("overview: a full answer reads through, items capped at three", () => {
  const o = O.toOverview({
    as_of: "2026-12-05T10:00:00Z",
    quiet: false,
    headline: "Here's what matters to you.",
    items: [item({ id: "1" }), item({ id: "2" }), item({ id: "3" }), item({ id: "4" })],
    watching: [{ id: "w", title: "SOL liquidation distance", detail: "Warns at 15%", market: "SOL", position_id: "p1" }],
  });
  assert.equal(o.items.length, 3);
  assert.deepEqual(o.items.map((x) => x.id), ["1", "2", "3"]);
  assert.equal(o.watching[0].market, "SOL");
  assert.equal(o.quiet, false);
});

test("overview: bad items and actions are dropped, never thrown", () => {
  const o = O.toOverview({
    headline: "Here's what matters to you.",
    items: [null, { title: "No body" }, item({ action: { type: "ask", label: "Ask" } }), item({ id: "x", action: { type: "open_market", symbol: "SOL", label: "Open SOL" } })],
    watching: "nope",
  });
  assert.equal(o.items.length, 2);
  assert.equal(o.items[0].action, null, "an ask with no prompt is dropped");
  assert.deepEqual(o.items[1].action, { type: "open_market", symbol: "SOL", label: "Open SOL" });
  assert.deepEqual(o.watching, []);
  assert.equal(O.toOverview(null), null);
  assert.equal(O.toOverview({ items: [] }), null, "no headline, not an overview");
});

test("overview: quiet means no items", () => {
  const o = O.toOverview({ headline: "Nothing significant has changed.", quiet: true, items: [item()] });
  assert.equal(o.quiet, true);
  assert.deepEqual(o.items, []);
  const empty = O.toOverview({ headline: "Here's what matters to you.", quiet: false, items: [] });
  assert.equal(empty.quiet, true, "no items reads as quiet");
});

test("home brief: the first item, the quiet line only with positions, otherwise nothing", () => {
  const busy = O.toOverview({ headline: "h", items: [item({ id: "first" }), item({ id: "second" })] });
  assert.deepEqual(O.briefFor(busy, false), { kind: "item", item: busy.items[0] });
  const quiet = O.toOverview({ headline: "Nothing significant has changed.", quiet: true });
  assert.deepEqual(O.briefFor(quiet, true), { kind: "quiet" });
  assert.equal(O.briefFor(quiet, false), null);
  assert.equal(O.briefFor(null, true), null, "a missing route shows nothing");
});

test("preview: reads the answer, drops bad rows, null without a sentence", () => {
  const p = P.toPreview({
    as_of: "t",
    notional_usd: 1000,
    liq_move_pct: 9.5,
    scenarios: [{ move_pct: -1, pnl_usd: -10, roe_pct: -10, beyond_liquidation: false }, { move_pct: "x" }],
    sentence: "At 10× a 1% move against you is about 10% of your margin, before fees and funding.",
    account: { exposure_before_usd: 0, exposure_after_usd: 1000, free_collateral_after_usd: null, line: null },
    reminders: [{ id: "max_leverage", text: "You set a maximum of 5× for yourself. This order is 10×." }, { id: "bad" }],
  });
  assert.equal(p.scenarios.length, 1);
  assert.equal(p.reminders.length, 1);
  assert.equal(p.account.line, null);
  assert.equal(P.toPreview({ notional_usd: 1000 }), null);
  assert.equal(P.toPreview({ sentence: "s" }), null);
});

test("scenario rows: 1, 2, 5 in order, signed with a typographic minus, liquidation marked", () => {
  const sc = [
    { move_pct: 5, pnl_usd: 500, roe_pct: 50, beyond_liquidation: false },
    { move_pct: -5, pnl_usd: -1000, roe_pct: -100, beyond_liquidation: true },
    { move_pct: 1, pnl_usd: 100, roe_pct: 10, beyond_liquidation: false },
    { move_pct: -1, pnl_usd: -100, roe_pct: -10, beyond_liquidation: false },
    { move_pct: 2, pnl_usd: 200, roe_pct: 20, beyond_liquidation: false },
    { move_pct: -2, pnl_usd: -200, roe_pct: -20, beyond_liquidation: false },
  ];
  const rows = F.scenarioRows(sc);
  assert.deepEqual(rows.map((r) => r.move), ["1%", "2%", "5%"]);
  assert.equal(rows[0].favour.usd, "+$100.00");
  assert.equal(rows[0].against.usd, "−$100.00");
  assert.equal(rows[2].against.beyond, true);
  assert.equal(rows[2].against.pct, "−100%");
  assert.equal(F.signedPct(2.5), "+2.5%");
  assert.equal(F.signedUsd(1234.5), "+$1,234.50");
  assert.equal(F.signedUsd(0), "$0.00");
});

test("scenarios fit open on a tall review, fold behind the disclosure on a small phone", () => {
  // a 375x667 screen: the lower region is 416pt (orderLayout), tight
  const small = F.orderLayout(580);
  assert.equal(F.scenariosFit({ bottomH: small.bottomH, tight: small.bottomH < 420, account: false, reminders: 0 }), false);
  // the tallest the lower region gets (60pt keys) still folds it: the figures card comes first
  const tall = F.orderLayout(1400);
  assert.equal(F.scenariosFit({ bottomH: tall.bottomH, tight: false, account: false, reminders: 0 }), false);
  // given the room, it sits open
  assert.equal(F.scenariosFit({ bottomH: 700, tight: false, account: false, reminders: 0 }), true);
  // more to say needs more room
  assert.equal(F.scenariosFit({ bottomH: 700, tight: false, account: true, reminders: 2 }), false);
  assert.equal(F.scenariosFit({ bottomH: 1000, tight: false, account: true, reminders: 2 }), true);
});
