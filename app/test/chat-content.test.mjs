// Unit tests for reading what an agent reply carries (src/api/chatContent.ts):
// cards, actions, suggestions and paragraphs, all read defensively.
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as X from "../src/api/chatContent.ts";

const market = { type: "market", symbol: "sol", name: "Solana", price_usd: 142.3, change_24h_pct: -2.1, funding_rate_pct: 0.01 };
const position = { type: "position", position_id: "p1", market: "SOL", side: "long", leverage: 3, move_since_entry_pct: 1.2, liquidation_distance_pct: 28.4 };

test("a market card is read, the symbol upper-cased", () => {
  assert.deepEqual(X.parseCard(market), { ...market, symbol: "SOL" });
});

test("missing numbers on a card are null, never 0", () => {
  const c = X.parseCard({ type: "market", symbol: "BTC", name: "Bitcoin" });
  assert.equal(c.price_usd, null);
  assert.equal(c.change_24h_pct, null);
  assert.equal(c.funding_rate_pct, null);
  const p = X.parseCard({ ...position, move_since_entry_pct: "1.2", liquidation_distance_pct: Number.NaN });
  assert.equal(p.move_since_entry_pct, null);
  assert.equal(p.liquidation_distance_pct, null);
});

test("a market card without a name uses its symbol", () => {
  assert.equal(X.parseCard({ type: "market", symbol: "JUP" }).name, "JUP");
});

test("unknown or malformed cards are left out, at most four kept", () => {
  const cards = X.parseCards([
    { type: "chart", symbol: "SOL" },
    null,
    "SOL",
    { type: "market" },
    { ...position, side: "sideways" },
    { ...position, leverage: 0 },
    market,
    position,
    { ...market, symbol: "BTC" },
    { ...market, symbol: "ETH" },
    { ...market, symbol: "JUP" },
  ]);
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map((c) => c.type), ["market", "position", "market", "market"]);
});

test("a missing or odd cards field reads as an empty list", () => {
  for (const v of [undefined, null, {}, "x", 3]) assert.deepEqual(X.parseCards(v), []);
  for (const v of [undefined, null, {}, "x", 3]) assert.deepEqual(X.parseActions(v), []);
  for (const v of [undefined, null, {}, "x", 3]) assert.deepEqual(X.parseSuggestions(v), []);
});

test("actions: the three known types, unknown and malformed ones left out, at most two", () => {
  const acts = X.parseActions([
    { type: "place_order", label: "Buy now", symbol: "SOL" },
    { type: "open_market", label: "", symbol: "SOL" },
    { type: "draft_order", label: "Draft", symbol: "SOL" },
    { type: "write_plan", label: "Plan" },
    { type: "open_market", label: "See SOL", symbol: "sol" },
    { type: "draft_order", label: "Short 2x", symbol: "BTC", side: "short", leverage: 2, margin_usd: 50 },
    { type: "write_plan", label: "Write a plan", position_id: "p1" },
  ]);
  assert.deepEqual(acts, [
    { type: "open_market", label: "See SOL", symbol: "SOL" },
    { type: "draft_order", label: "Short 2x", symbol: "BTC", side: "short", leverage: 2, margin_usd: 50 },
  ]);
});

test("a drafted order without figures keeps them null", () => {
  const a = X.parseAction({ type: "draft_order", label: "Long SOL", symbol: "SOL", side: "long", leverage: null, margin_usd: -5 });
  assert.equal(a.leverage, null);
  assert.equal(a.margin_usd, null);
});

test("long labels are shortened", () => {
  const a = X.parseAction({ type: "open_market", label: "x".repeat(80), symbol: "SOL" });
  assert.ok(a.label.length <= 40);
  assert.ok(a.label.endsWith("…"));
});

test("suggestions: trimmed, no repeats, no empties, at most three", () => {
  assert.deepEqual(X.parseSuggestions([" How far is liquidation? ", "how far is liquidation?", "", 4, "Am I paying funding?", "What is my plan?", "One more"]), [
    "How far is liquidation?",
    "Am I paying funding?",
    "What is my plan?",
  ]);
});

test("paragraphs split on blank lines and keep single line breaks", () => {
  assert.deepEqual(X.paragraphs("One.\n\nTwo,\nstill two.\r\n\r\n\n  Three.  \n\n"), ["One.", "Two,\nstill two.", "Three."]);
  assert.deepEqual(X.paragraphs("Just one."), ["Just one."]);
  assert.deepEqual(X.paragraphs(""), []);
  assert.deepEqual(X.paragraphs(undefined), []);
});

test("withContent fills in empty cards and actions on an older message", () => {
  const m = X.withContent({ id: "m1", role: "assistant", text: "Hi" });
  assert.deepEqual(m.cards, []);
  assert.deepEqual(m.actions, []);
  assert.equal(m.text, "Hi");
  assert.equal(X.withContent({ id: "m2", text: null }).text, "");
});

test("a plan's market comes from the reply's card, else the open positions", () => {
  const a = { type: "write_plan", label: "Plan", position_id: "p1" };
  assert.equal(X.planMarket(a, [X.parseCard(position)], []), "SOL");
  assert.equal(X.planMarket(a, [], [{ id: "p1", market: "BTC" }]), "BTC");
  assert.equal(X.planMarket(a, [], [{ id: "p2", market: "BTC" }]), null);
});

test("a facts card: rows read defensively, a bad row dropped, no rows means no card", () => {
  const facts = {
    type: "facts",
    kind: "position",
    title: "Your live SOL long",
    position_id: "phoenix:0:SOL",
    market: "SOL",
    side: "long",
    rows: [
      { label: "Unrealized P&L", value: "−$2.08", sub: "−5.1% on $41.11 margin", tone: "loss", pnl: true },
      { label: "From liquidation", value: "2.3%", tone: "risk" },
      { label: "", value: "x" },
      "junk",
    ],
    warning: null,
    note: null,
    as_of: "2026-12-05T18:44:00.000Z",
  };
  const c = X.parseCard(facts);
  assert.equal(c.type, "facts");
  assert.equal(c.rows.length, 2);
  assert.deepEqual(c.rows[1], { label: "From liquidation", value: "2.3%", sub: null, tone: "risk", pnl: false });
  assert.equal(c.as_of, "2026-12-05T18:44:00.000Z");
  assert.equal(X.parseCard({ ...facts, as_of: "later" }).as_of, null);
  assert.equal(X.parseCard({ ...facts, rows: [] }), null);
  assert.equal(X.parseCard({ ...facts, kind: "chart" }), null);
  assert.equal(X.planMarket({ type: "write_plan", label: "x", position_id: "phoenix:0:SOL" }, [c], []), "SOL");
});
