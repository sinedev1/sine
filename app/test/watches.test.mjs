// Unit tests for watches (src/api/watches.ts), the confirm_watch chat action (src/api/chatContent.ts),
// the daily brief (src/api/brief.ts) and "Worth understanding" (src/api/notable.ts). No network.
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

const W = await import("../src/api/watches.ts");
const CC = await import("../src/api/chatContent.ts");
const B = await import("../src/api/brief.ts");
const N = await import("../src/api/notable.ts");

const rule = { metric: "funding", market: "SOL", position_id: null, op: "above", value: 0.012, window: "30d", unit: "%/h" };
const draft = { text: "Tell me if SOL funding gets unusually high", summary: "SOL funding above the top 10% of its last 30 days", rule };

test("watches: a draft needs words, a summary and a valid rule", () => {
  assert.deepEqual(W.toDraft(draft), draft);
  assert.equal(W.toDraft({ ...draft, summary: " " }), null);
  assert.equal(W.toDraft({ ...draft, rule: { ...rule, metric: "sentiment" } }), null);
  assert.equal(W.toDraft({ ...draft, rule: { ...rule, op: "near" } }), null);
  assert.equal(W.toDraft({ ...draft, rule: { ...rule, value: Number.NaN } }), null);
  assert.equal(W.toDraft(null), null);
});

test("watches: the list reads either shape and drops broken rows", () => {
  const w = { ...draft, id: "w1", paused: true, created_at: "2026-12-05T10:00:00Z", last_fired_at: null };
  assert.equal(W.toWatches([w, { id: "x" }]).length, 1);
  assert.equal(W.toWatches({ watches: [w] })[0].paused, true);
  assert.deepEqual(W.toWatches({ nope: 1 }), []);
  assert.equal(W.toWatch({ ...draft }), null, "no id");
});

test("watches: a draft answer is understood only with a usable watch", () => {
  assert.equal(W.toDraftAnswer({ understood: true, watch: draft, note: null }).understood, true);
  const a = W.toDraftAnswer({ understood: true, watch: { text: "x" }, note: "I can only watch funding, price, open interest and liquidation distance." });
  assert.equal(a.understood, false);
  assert.match(a.note, /only watch/);
  assert.equal(W.toDraftAnswer({ understood: false, watch: null, note: null }).understood, false);
  assert.equal(W.toDraftAnswer("nope"), null);
});

test("watches: only messages that open by asking to be told go to the draft", () => {
  for (const t of ["Tell me if SOL drops below 120", "let me know when BTC funding flips", "Watch for ETH open interest jumping", "please notify me when my SOL position is 10% from liquidation", "Can you let me know if funding goes above 0.01%", "keep an eye on SOL funding"])
    assert.equal(W.looksLikeWatch(t), true, t);
  for (const t of ["What should I watch for?", "Why did you tell me that?", "How is my SOL position?", "I want to know if this is risky"]) assert.equal(W.looksLikeWatch(t), false, t);
});

test("watches: the overview's rows leave out the trader's own watches", () => {
  const own = [{ id: "w1", summary: "SOL funding above 0.01%/h" }];
  const rows = [
    { id: "w1", title: "anything" },
    { id: "watch:w1", title: "anything" },
    { id: "t-liq", title: "sol funding above 0.01%/h" },
    { id: "t-other", title: "Liquidation distance" },
  ];
  assert.deepEqual(W.othersWatched(rows, own).map((r) => r.id), ["t-other"]);
});

test("chat: a confirm_watch action carries its draft, nested or flat; a broken one is dropped", () => {
  const a = CC.parseAction({ type: "confirm_watch", watch: draft });
  assert.equal(a.type, "confirm_watch");
  assert.equal(a.watch.summary, draft.summary);
  assert.equal(CC.parseAction({ type: "confirm_watch", label: "Start watching", ...draft }).label, "Start watching");
  assert.equal(CC.parseAction({ type: "confirm_watch", watch: { text: "x" } }), null);
  assert.equal(CC.parseActions([{ type: "confirm_watch", watch: draft }, { type: "open_market", label: "Open SOL", symbol: "sol" }]).length, 2);
});

test("brief: shown only with a greeting and something to say", () => {
  const raw = { as_of: "2026-12-05T08:00:00Z", since: "2026-12-04T20:00:00Z", show: true, greeting: "Good morning.", account: { value_usd: 1200, change_usd: -12.5 }, sections: [{ key: "positions", title: "Positions", body: "SOL moved 3.1% against your long." }, { key: "bogus", title: "Funding", body: "You paid $1.20." }, { title: "", body: "x" }], hidden: false };
  const b = B.toBrief(raw);
  assert.equal(b.show, true);
  assert.equal(b.sections.length, 2);
  assert.equal(b.sections[1].key, "market");
  assert.equal(b.account.change_usd, -12.5);
  assert.equal(B.toBrief({ ...raw, sections: [] }).show, false);
  assert.equal(B.toBrief({ ...raw, greeting: "" }).show, false);
  assert.equal(B.toBrief({ ...raw, show: false }).show, false);
  assert.equal(B.toBrief([]), null);
});

test("brief: at most three sections at first, the rest behind Show all", () => {
  const secs = [1, 2, 3, 4, 5].map((i) => ({ key: "market", title: `T${i}`, body: "b" }));
  assert.deepEqual(B.briefRows(secs, false), { rows: secs.slice(0, 3), more: 2 });
  assert.equal(B.briefRows(secs, true).rows.length, 5);
  assert.equal(B.briefRows(secs.slice(0, 3), false).more, 0);
  assert.equal(B.tzOffsetMin({ getTimezoneOffset: () => -60 }), 60);
});

test("notable: held first, at most six, empty is valid, malformed is null", () => {
  const it = (symbol, held = false) => ({ symbol, tag: "Funding", title: "Funding outside its 30-day range", body: "0.031%/h; the 30-day range was 0.002% to 0.018%.", held });
  const n = N.toNotable({ as_of: "x", items: [it("btc"), it("SOL", true), it("A"), it("B"), it("C"), it("D"), it("E"), { symbol: "F" }], note: "Selected for relevance, not predicted returns." });
  assert.deepEqual(n.items.map((i) => i.symbol), ["SOL", "BTC", "A", "B", "C", "D"]);
  assert.equal(N.toNotable({ as_of: "x", items: [], note: null }).items.length, 0);
  assert.equal(N.toNotable({ as_of: "x" }), null);
  assert.equal(N.toNotable({ items: [{ ...it("X"), tag: "AI pick" }] }).items[0].tag, "Market structure");
});
