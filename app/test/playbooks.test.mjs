// Unit tests for reading playbooks and their results, and the editor's draft (src/api/playbooks.ts),
// and the plan step's playbook and liquidation helpers (src/lib/orderFlow.ts). No network.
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

const P = await import("../src/api/playbooks.ts");
const F = await import("../src/lib/orderFlow.ts");

test("toPlaybooks: reads good rows, drops bad and archived ones", () => {
  const list = P.toPlaybooks({
    playbooks: [
      { id: "a", name: "Breakout", entry: "Range break", wrong_if: [{ type: "move_against", params: { pct: 3 } }, { type: "time_elapsed", params: { hours: 0 } }], hold_hours: 72, max_leverage: 5, created_at: "x", archived: false },
      { id: "b", name: "Old", archived: true },
      { id: "", name: "No id" },
      { id: "c", name: "Funding", wrong_if: [{ type: "funding_above", params: { rate_pct: 0.1 } }], hold_hours: -1, max_leverage: "5" },
      "junk",
    ],
  });
  assert.equal(list.length, 2);
  assert.deepEqual(list[0].wrong_if, [{ type: "move_against", params: { pct: 3 } }]);
  assert.equal(list[0].hold_hours, 72);
  assert.equal(list[1].hold_hours, null);
  assert.equal(list[1].max_leverage, null);
  assert.equal(list[1].wrong_if[0].type, "other");
  assert.deepEqual(P.toPlaybooks(null), []);
  assert.deepEqual(P.toPlaybooks({ playbooks: "x" }), []);
});

test("toResults: keeps null win rates, falls back to the standard note", () => {
  const r = P.toResults({
    as_of: "t",
    rows: [
      { playbook_id: "a", name: "Breakout", trades: 9, wins: 5, win_rate_pct: 55.6, net_usd: 412.3, avg_hold_hours: 30, estimated: true },
      { playbook_id: null, name: "No plan", trades: 2, wins: null, win_rate_pct: null, net_usd: null, avg_hold_hours: null, estimated: false },
      { name: "bad" },
    ],
  });
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[1].playbook_id, null);
  assert.equal(r.rows[1].win_rate_pct, null);
  assert.equal(r.rows[0].estimated, true);
  assert.equal(r.note, "Past results, not a prediction.");
  assert.equal(P.toResults({}), null);
});

test("words: durations, conditions, results", () => {
  assert.equal(P.durationText(4), "4 hours");
  assert.equal(P.durationText(1), "1 hour");
  assert.equal(P.durationText(24), "1 day");
  assert.equal(P.durationText(72), "3 days");
  assert.equal(P.durationText(168), "1 week");
  assert.equal(P.durationText(336), "2 weeks");
  assert.equal(P.durationText(36), "36 hours");
  assert.equal(P.wrongText({ type: "move_against", params: { pct: 5 } }), "It moves 5% against me");
  assert.equal(P.wrongText({ type: "time_elapsed", params: { hours: 48 } }), "2 days pass");
  assert.equal(P.wrongText({ type: "time_elapsed", params: { hours: 24 } }), "1 day passes");
  assert.deepEqual(P.resultWords({ trades: 9, win_rate_pct: 55.6 }), { trades: "9 trades", rate: "56% won" });
  assert.deepEqual(P.resultWords({ trades: 1, win_rate_pct: null }), { trades: "1 trade", rate: "Not enough trades yet" });
});

test("draft: needs a name, when, and a condition; round-trips a playbook", () => {
  assert.equal(P.draftInput(P.DEFAULT_DRAFT), null);
  const d = { ...P.DEFAULT_DRAFT, name: "  Breakout ", entry: "Range break" };
  assert.deepEqual(P.draftInput(d), { name: "Breakout", entry: "Range break", wrong_if: [{ type: "move_against", params: { pct: 5 } }], hold_hours: null, max_leverage: null });
  assert.deepEqual(P.draftInput({ ...d, wrongKind: "time", timeN: 3, timeUnit: "days" }).wrong_if, [{ type: "time_elapsed", params: { hours: 72 } }]);
  assert.equal(P.draftInput({ ...d, wrongKind: "own", ownText: "  " }), null);
  assert.equal(P.draftInput({ ...d, name: "x".repeat(60) }).name.length, P.NAME_MAX);
  const pb = { id: "a", name: "B", entry: "E", wrong_if: [{ type: "time_elapsed", params: { hours: 6 } }, { type: "other", raw: { type: "oi_drop", params: { pct: 10 } } }], hold_hours: 24, max_leverage: 10, created_at: "", archived: false };
  const back = P.draftFrom(pb);
  assert.equal(back.wrongKind, "time");
  assert.equal(back.timeUnit, "hours");
  assert.equal(back.timeN, 6);
  assert.deepEqual(P.draftInput(back), { name: "B", entry: "E", wrong_if: [{ type: "time_elapsed", params: { hours: 6 } }, { type: "oi_drop", params: { pct: 10 } }], hold_hours: 24, max_leverage: 10 });
});

test("plan step: no price line that liquidation reaches first", () => {
  const long = { market: "SOL", side: "long", entry_price: 100 };
  // 2x: liquidation far away, the usual choices
  assert.deepEqual(F.quickChoices(long, 51), ["move5", "move10", "week"]);
  // 20x: liquidation at about 95.5; 5% (95) and 10% are past it, 2% (98) is not
  assert.deepEqual(F.quickChoices(long, 95.5), ["move2", "week"]);
  // 10x: liquidation about 90.5: 5% fine, 10% (90) past it
  assert.deepEqual(F.quickChoices(long, 90.5), ["move5", "week"]);
  // unknown liquidation: nothing is filtered
  assert.deepEqual(F.quickChoices(long, null), ["move5", "move10", "week"]);
  const short = { market: "SOL", side: "short", entry_price: 100 };
  assert.deepEqual(F.quickChoices(short, 104.5), ["move2", "week"]);
  assert.deepEqual(F.quickChoices(short, 150), ["move5", "move10", "week"]);
  // at exactly the liquidation price counts as past it
  assert.equal(F.beyondLiquidation("long", 95, 95), true);
  assert.equal(F.beyondLiquidation("short", 105, 105.01), false);
});

test("plan step: a playbook's line, day, and plain facts for this position", () => {
  const now = new Date(2026, 11, 5, 12);
  const target = { market: "SOL", side: "long", entry_price: 100, leverage: 20, liquidation: 95.5 };
  const a = F.playbookFacts([{ type: "move_against", params: { pct: 3 } }], 5, target, now);
  assert.deepEqual(a, { price: 97, day: null, beyondLiq: false, overCeiling: true });
  const b = F.playbookFacts([{ type: "move_against", params: { pct: 10 } }], null, target, now);
  assert.equal(b.beyondLiq, true);
  assert.equal(b.overCeiling, false);
  const c = F.playbookFacts([{ type: "time_elapsed", params: { hours: 48 } }], 20, target, now);
  assert.deepEqual(c, { price: null, day: "Dec 7", beyondLiq: false, overCeiling: false });
});
