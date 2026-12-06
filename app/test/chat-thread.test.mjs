// Unit tests for how the agent thread treats time and repetition (src/api/chatThread.ts):
// alert states (current, earlier, closed), repeats shown once, the key figure of a
// liquidation alert, "Write a plan" once per position, starters, and clock times.
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as X from "../src/api/chatThread.ts";

const at = (h, m = 0) => new Date(2026, 11, 5, h, m).toISOString();
const alert = (id, kind, created_at, extra = {}) => ({ id, kind, severity: kind === "liq_distance" ? "high" : "medium", position_id: "p1", body: `${kind} body`, created_at, ...extra });
const open = [{ id: "p1", opened_at: at(17), has_thesis: false, liquidation_distance_pct: 2.3 }];

test("critical alerts: liquidation, a plan line reached, liquidated, or high severity", () => {
  assert.equal(X.isCritical({ kind: "liq_distance", severity: "high" }), true);
  assert.equal(X.isCritical({ kind: "invalidation_hit", severity: null }), true);
  assert.equal(X.isCritical({ kind: "abnormal_move", severity: "medium" }), false);
  assert.equal(X.isCritical({ kind: "funding_extreme", severity: "medium" }), false);
});

test("the key figure of a liquidation alert comes from its snapshot, as it was then", () => {
  const evidence = { trigger: { data_snapshot: { position: { liq_distance_pct: 3.1, liq_price: 57.64 } } } };
  assert.deepEqual(X.alertFigure({ kind: "liq_distance", evidence }), { pct: 3.1, price: 57.64 });
  assert.equal(X.alertFigure({ kind: "abnormal_move", evidence }), null);
  assert.equal(X.alertFigure({ kind: "liq_distance", evidence: {} }), null);
});

test("an older alert of the same kind for the same position is earlier; other kinds stay current", () => {
  const a = [alert("a1", "liq_distance", at(18, 43), { body: "3.1% away" }), alert("a2", "abnormal_move", at(18, 43)), alert("a3", "liq_distance", at(18, 50), { body: "2.3% away" })];
  const { shown, state } = X.alertStates(a, open);
  assert.deepEqual(shown.map((m) => m.id), ["a1", "a2", "a3"]); // oldest first
  assert.equal(state.get("a1"), "earlier");
  assert.equal(state.get("a2"), "current");
  assert.equal(state.get("a3"), "current");
});

test("a repeat of the same alert, word for word, is shown once (the newest)", () => {
  const a = [alert("a1", "abnormal_move", at(18, 0)), alert("a2", "abnormal_move", at(18, 30))];
  const { shown, state } = X.alertStates(a, open);
  assert.deepEqual(shown.map((m) => m.id), ["a2"]);
  assert.equal(state.get("a2"), "current");
});

test("alerts about a position no longer open, or from before it opened, are closed; unknown positions call nothing closed", () => {
  const a = [alert("gone", "liq_distance", at(18), { position_id: "p9" }), alert("old", "abnormal_move", at(16)), alert("now", "funding_extreme", at(18))];
  const { state } = X.alertStates(a, open);
  assert.equal(state.get("gone"), "closed");
  assert.equal(state.get("old"), "closed"); // p1 opened at 17:00: an alert from 16:00 is about an earlier position
  assert.equal(state.get("now"), "current");
  assert.equal(X.alertStates(a, null).state.get("gone"), "current");
});

test("Write a plan shows once per open position without a plan, on the newest reply that offers it", () => {
  const msgs = [
    { id: "m1", role: "assistant", cards: [{ type: "position", position_id: "p1" }], actions: [{ type: "write_plan", position_id: "p1" }] },
    { id: "u1", role: "user", cards: [], actions: [] },
    { id: "m2", role: "assistant", cards: [{ type: "position", position_id: "p1" }], actions: [] },
    { id: "m3", role: "assistant", cards: [{ type: "market" }], actions: [] },
  ];
  assert.deepEqual([...X.planHosts(msgs, open)], [["m2", ["p1"]]]);
  assert.deepEqual([...X.planHosts(msgs, [{ ...open[0], has_thesis: true }])], []);
  assert.deepEqual([...X.planHosts(msgs, [])], []); // closed
  assert.deepEqual([...X.planHosts(msgs, null)], [["m1", ["p1"]]]); // unknown: only where the agent offered it
});

test("starters follow the state of the position", () => {
  assert.deepEqual(X.starterKeys(open[0]), ["chat.sLiq", "chat.sMove1", "chat.sPlan", "chat.sFundingCost"]);
  assert.deepEqual(X.starterKeys({ ...open[0], liquidation_distance_pct: 40, has_thesis: true }), ["chat.sHow", "chat.sLine", "chat.sMove1", "chat.sFundingCost"]);
  assert.deepEqual(X.starterKeys(null), ["chat.sMoving", "chat.sTopTraders", "chat.sFunding"]);
});

test("clock times: the time today, the day and time otherwise", () => {
  const now = new Date(2026, 11, 5, 19, 0);
  assert.equal(X.clockTime(at(18, 43), now), "6:43 PM");
  assert.equal(X.clockTime(at(0, 5), now), "12:05 AM");
  assert.equal(X.clockTime(new Date(2026, 11, 4, 12, 30).toISOString(), now), "Dec 4, 12:30 PM");
  assert.equal(X.clockTime("nope", now), "");
  assert.equal(X.hasFigures("Liquidation is 2.3% away"), true);
  assert.equal(X.hasFigures("Sure, a little."), false);
});
