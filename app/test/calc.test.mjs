// Unit tests for the calculators in the chat (src/api/calc.ts, src/api/chatContent.ts parseCalc /
// write_plan drafts, src/api/chatThread.ts challengeHosts): reading the table, the chips and
// where "Challenge my plan" shows. No network.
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

const K = await import("../src/api/calc.ts");
const X = await import("../src/api/chatContent.ts");
const H = await import("../src/api/chatThread.ts");
const O = await import("../src/api/overview.ts");

const calc = {
  as_of: "2026-12-06T10:00:00Z",
  kind: "compare_leverage",
  title: "SOL long, $100 margin",
  columns: ["Leverage", "Liquidation", "1% against you"],
  rows: [
    { label: "3×", cells: ["−32.1%", "−$3.00"], pnl: true },
    { label: "10×", cells: ["−9.4%", "−$10.00"], tone: "notice", pnl: true },
    { label: "25×", cells: ["−3.6%"], tone: "warn" },
    { label: "", cells: ["x"] },
    { label: "bad" },
  ],
  note: "Before fees and funding.",
};

test("calc: a table reads through; short rows are padded, bad rows dropped, heads kept when they fit", () => {
  const c = X.parseCalc(calc);
  assert.equal(c.title, "SOL long, $100 margin");
  assert.equal(c.rows.length, 3);
  assert.deepEqual(c.rows[2], { label: "25×", cells: ["−3.6%", ""], tone: "warn", pnl: false });
  assert.equal(c.rows[1].tone, "notice");
  assert.equal(c.rows[0].pnl, true);
  assert.deepEqual(c.columns, ["Leverage", "Liquidation", "1% against you"]);
  assert.equal(c.note, "Before fees and funding.");
  assert.equal(c.as_of, "2026-12-06T10:00:00Z");
});

test("calc: heads that do not fit the cells are dropped; no rows or no title is no table", () => {
  assert.deepEqual(X.parseCalc({ ...calc, columns: ["One"] }).columns, []);
  assert.deepEqual(X.parseCalc({ ...calc, columns: ["Liquidation", "1%"] }).columns, ["Liquidation", "1%"]);
  assert.equal(X.parseCalc({ ...calc, rows: [] }), null);
  assert.equal(X.parseCalc({ ...calc, title: " " }), null);
  assert.equal(X.parseCalc(null), null);
  assert.equal(X.parseCalc({ ...calc, as_of: "soon" }).as_of, null);
});

test("calc: a reply's calc card is read among the others", () => {
  const cards = X.parseCards([{ type: "calc", ...calc }, { type: "calc", title: "Empty", rows: [] }]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, "calc");
  assert.equal(cards[0].kind, "compare_leverage");
});

test("write_plan: a draft is kept with its lines and hold; without words it is a plain plan action", () => {
  const a = X.parseAction({
    type: "write_plan",
    label: "Turn this into a plan",
    position_id: "p1",
    draft: { text: "SOL holds 180", wrong_if: [{ type: "price_level", params: { price: 175, direction: "below" } }, { type: "x" }], hold_hours: 48 },
  });
  assert.deepEqual(a.draft, { text: "SOL holds 180", wrong_if: [{ type: "price_level", params: { price: 175, direction: "below" } }], hold_hours: 48 });
  assert.equal(X.parseAction({ type: "write_plan", label: "Plan", position_id: "p1", draft: { text: "" } }).draft, null);
  assert.equal(X.parseAction({ type: "write_plan", label: "Plan", position_id: "p1", draft: { text: "Hold", hold_hours: -3 } }).draft.hold_hours, null);
});

test("planHosts: a drafted plan does not take the thread's one Write a plan", () => {
  const open = [{ id: "p1", opened_at: null, has_thesis: false, liquidation_distance_pct: 30 }];
  const msgs = [{ id: "m1", role: "assistant", cards: [], actions: [{ type: "write_plan", position_id: "p1", draft: { text: "x" } }] }];
  assert.deepEqual([...H.planHosts(msgs, open)], []);
});

test("challengeHosts: once per position with a plan, on the newest card for it", () => {
  const open = [
    { id: "p1", opened_at: null, has_thesis: true, liquidation_distance_pct: 30 },
    { id: "p2", opened_at: null, has_thesis: false, liquidation_distance_pct: 30 },
  ];
  const card = (id) => ({ type: "position", position_id: id });
  const msgs = [
    { id: "m1", role: "assistant", cards: [card("p1"), card("p2")], actions: [] },
    { id: "m2", role: "user", cards: [card("p1")], actions: [] },
    { id: "m3", role: "assistant", cards: [card("p1")], actions: [] },
  ];
  assert.deepEqual([...H.challengeHosts(msgs, open)], [["m3", ["p1"]]]);
  assert.deepEqual([...H.challengeHosts(msgs, null)], []);
  assert.deepEqual([...H.challengeHosts(msgs, [])], []);
});

test("leverage set: the position's own and the nearest common steps, three, lowest first", () => {
  assert.deepEqual(K.leverageSet(10), [5, 10, 20]);
  assert.deepEqual(K.leverageSet(3), [2, 3, 5]);
  assert.deepEqual(K.leverageSet(7.5), [5, 7.5, 10]);
  assert.deepEqual(K.leverageSet(15), [10, 15, 20]);
  assert.ok(K.leverageSet(40).every((x) => x <= 40));
  assert.ok(K.leverageSet(40).length <= 3);
});

const words = (k) => ({ "calc.chipHalf": "What if I close half?", "calc.chipLeverage": "Compare leverage", "calc.chipStress": "Stress test", "calc.chipStressAll": "Stress test my positions" })[k];
const pos = { id: "p1", market: "SOL", side: "long", leverage: 5, collateral_usd: 100 };

test("calc chips: close half, compare leverage, stress test for the position", () => {
  const cs = K.calcChips(pos, 1, words);
  assert.deepEqual(cs.map((c) => c.question), ["What if I close half?", "Compare leverage", "Stress test"]);
  assert.deepEqual(cs[0].request, { kind: "partial_close", position_id: "p1", close_pct: 50 });
  assert.deepEqual(cs[1].request, { kind: "compare_leverage", market: "SOL", side: "long", margin_usd: 100, leverages: K.leverageSet(5) });
  assert.deepEqual(cs[2].request, { kind: "stress", position_id: "p1" });
});

test("calc chips: no margin, no comparison; two positions, the stress test is account-wide; no position, none", () => {
  assert.deepEqual(K.calcChips({ ...pos, collateral_usd: null }, 1, words).map((c) => c.key), ["half", "stress"]);
  const all = K.calcChips(pos, 2, words).find((c) => c.key === "stress");
  assert.deepEqual(all.request, { kind: "stress" });
  assert.equal(all.question, "Stress test my positions");
  assert.deepEqual(K.calcChips(null, 0, words), []);
});

test("calc chips take places, never add one past the limit", () => {
  const cs = K.calcChips(pos, 1, words);
  assert.deepEqual(K.withCalcChips(["How is it?", "1% move?", "Funding?", "Plan?"], cs, ["1% move?", "Funding?"], 4), ["How is it?", "What if I close half?", "Compare leverage", "Plan?"]);
  assert.deepEqual(K.withCalcChips(["A", "B"], cs, [], 3), ["A", "B", "What if I close half?"]);
  assert.deepEqual(K.withCalcChips(["A", "B", "C"], cs, [], 3), ["A", "B", "C"]);
  assert.deepEqual(K.withCalcChips(["Stress test", "B"], cs, [], 3), ["Stress test", "B", "What if I close half?"]);
  assert.deepEqual(K.withCalcChips(["A", "B"], [], ["A"], 3), ["A", "B"]);
});

test("overview: a fired watch is its own kind", () => {
  const o = O.toOverview({ as_of: "2026-12-06T10:00:00Z", quiet: false, headline: "Here's what matters to you.", items: [{ id: "w1", kind: "watch", tone: "notice", title: "Watch", body: "SOL funding is above 0.05%.", action: null }], watching: [] });
  assert.equal(o.items[0].kind, "watch");
});
