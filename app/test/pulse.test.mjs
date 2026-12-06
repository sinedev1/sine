// Unit tests for reading the market Pulse and the lines it shows (src/api/pulseContent.ts).
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// the app imports without extensions ("../strings"); let node find the .ts file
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

const P = await import("../src/api/pulseContent.ts");
const fmt = (v) => `$${v.toFixed(2)}`;

const full = {
  symbol: "SOL",
  as_of: "2026-12-05T14:30:00Z",
  top_traders: {
    source: "Hyperliquid",
    as_of: "2026-12-05T14:29:00Z",
    cohort_size: 50,
    cohort_rule: "The 50 accounts with the highest profit this month.",
    long_count: 22,
    short_count: 9,
    flat_count: 19,
    long_usd: 7_100_000,
    short_usd: 2_900_000,
    long_share_pct: 71,
    avg_long_entry: 54.8,
    avg_short_entry: 58.1,
    traders: [
      { rank: 2, address: "0x12ab000000000000000000000000000000009f3c", label: "0x12ab…9f3c", side: "short", size_usd: 500_000, entry_price: 58, leverage: 3, open_pnl_usd: -1200, liquidation_price: 80, month_pnl_usd: 40_000, month_roi_pct: 12.5, account_value_usd: 1_000_000 },
      { rank: 1, address: "0xabcd000000000000000000000000000000001234", side: "long", size_usd: 2_000_000, entry_price: 54, leverage: null, open_pnl_usd: 3000, liquidation_price: null, month_pnl_usd: 90_000, month_roi_pct: 30, account_value_usd: 4_000_000 },
      { rank: 3, label: "bad", side: "sideways", size_usd: 1000 },
      { rank: 4, label: "zero", side: "long", size_usd: 0 },
      "nonsense",
    ],
  },
  flow: { source: "Hyperliquid", window_minutes: 12, trades: 431, buy_usd: 5_800_000, sell_usd: 4_200_000, buy_share_pct: 58, largest: { side: "buy", usd: 900_000, price: 55.1, at: "2026-12-05T14:25:00Z" } },
  book: { source: "Hyperliquid", within_pct: 1, bid_usd: 5.4e6, ask_usd: 4.6e6, bid_share_pct: null, spread_bps: 1.2 },
  spot_flow: { source: "CoinGecko", pool: "Orca SOL/USDC", window_minutes: 30, trades: 120, buy_usd: 610_000, sell_usd: 390_000, buy_share_pct: 61 },
  crowd: { source: "Hyperliquid", funding_rate_hourly_pct: 0.0012, funding_apr_pct: 10.5, open_interest_usd: 1e9, day_volume_usd: 2e9 },
  reading: ["Most top traders are long.", "", 4, "Buyers led the last 12 minutes.", "Spot buyers too.", "extra"],
  notes: ["Spot trades come from one pool."],
  attribution: "Data from Hyperliquid and CoinGecko",
};

test("a full answer parses, keeping only rows that parse, largest first", () => {
  const p = P.toPulse(full);
  assert.equal(p.symbol, "SOL");
  assert.equal(p.as_of, Date.parse("2026-12-05T14:30:00Z"));
  const tt = p.top_traders;
  assert.equal(tt.long_count, 22);
  assert.equal(tt.long_share_pct, 71);
  assert.equal(tt.traders.length, 2);
  assert.equal(tt.traders[0].side, "long");
  assert.equal(tt.traders[0].label, "0xabcd…1234", "a missing label is made from the address");
  assert.equal(tt.traders[0].leverage, null);
  assert.equal(tt.traders[1].label, "0x12ab…9f3c");
  assert.equal(p.flow.largest.side, "buy");
  assert.deepEqual(p.reading, ["Most top traders are long.", "Buyers led the last 12 minutes.", "Spot buyers too."]);
  assert.equal(p.crowd.funding_apr_pct, 10.5);
  assert.equal(P.pulseView(p).kind, "full");
});

test("a share missing from the backend is worked out from the two dollar figures, never made up", () => {
  const p = P.toPulse(full);
  assert.equal(p.book.bid_share_pct, 54);
  assert.equal(P.shareOf(null, 0, 0), null);
  assert.equal(P.shareOf(null, null, 5), null);
  assert.equal(P.shareOf(140, 1, 3), 25, "an out-of-range share is ignored");
  const noShare = P.toPulse({ top_traders: { ...full.top_traders, long_share_pct: null, long_usd: null } });
  assert.equal(noShare.top_traders.long_share_pct, null);
});

test("a block missing a figure it needs is dropped; every block can be null", () => {
  const p = P.toPulse({
    symbol: "SOL",
    top_traders: { ...full.top_traders, cohort_size: "fifty" },
    flow: { ...full.flow, window_minutes: 0 },
    book: { ...full.book, ask_usd: "lots" },
    spot_flow: { ...full.spot_flow, pool: "" },
    crowd: { source: "Hyperliquid" },
    reading: "not a list",
  });
  assert.equal(p.top_traders, null);
  assert.equal(p.flow, null);
  assert.equal(p.book, null);
  assert.equal(p.spot_flow, null);
  assert.equal(p.crowd, null);
  assert.deepEqual(p.reading, []);
  assert.deepEqual(p.notes, []);
  assert.equal(P.toPulse(null), null);
  assert.equal(P.toPulse([1, 2]), null);
});

test("numeric strings are read; NaN and Infinity are not", () => {
  const p = P.toPulse({ flow: { window_minutes: "15", buy_usd: "300", sell_usd: "100", trades: "12" } });
  assert.equal(p.flow.window_minutes, 15);
  assert.equal(p.flow.buy_share_pct, 75);
  assert.equal(p.flow.trades, 12);
  assert.equal(P.num(Number.NaN), null);
  assert.equal(P.num(Infinity), null);
  assert.equal(P.num(""), null);
});

test("what the card does with no blocks: a sentence, or nothing", () => {
  assert.deepEqual(P.pulseView(null), { kind: "hide" });
  assert.deepEqual(P.pulseView(P.toPulse({ notes: ["Hyperliquid did not answer."] })), { kind: "note", line: "Hyperliquid did not answer." });
  assert.deepEqual(P.pulseView(P.toPulse({ reading: ["Quiet market."], notes: ["x"] })), { kind: "note", line: "Quiet market." });
  assert.deepEqual(P.pulseView(P.toPulse({})), { kind: "hide" });
});

test("lines", () => {
  const p = P.toPulse(full);
  assert.equal(P.topCountLine(p.top_traders), "22 long · 9 short of the top 50 on Hyperliquid");
  assert.equal(P.bookLine(p.book), "Order book: bids 54% · asks 46% within 1% of the price");
  assert.equal(P.spotLine(p.spot_flow), "Spot on Orca SOL/USDC: 61% buys, last 30 min");
  assert.equal(P.fromLine(p), "From Hyperliquid and CoinGecko");
  assert.equal(P.fromLine(P.toPulse({ flow: full.flow })), "From Hyperliquid");
  assert.equal(P.fromLine(P.toPulse({})), null);
  assert.equal(P.windowText(12), "12 min");
  assert.equal(P.windowText(60), "1 h");
  assert.equal(P.windowText(90), "90 min");
  assert.equal(P.askQuestion("SOL", p), "What are top traders doing in SOL?");
  assert.equal(P.askQuestion("SOL", P.toPulse({ flow: full.flow })), "What does the order flow say about SOL?");
});

test("your entry beside theirs, for the side you hold, only when both are known", () => {
  const tt = P.toPulse(full).top_traders;
  assert.equal(P.entryLine(tt, "long", 56.17, fmt), "Top longs entered at $54.80 on average. You entered at $56.17.");
  assert.equal(P.entryLine(tt, "short", 57, fmt), "Top shorts entered at $58.10 on average. You entered at $57.00.");
  assert.equal(P.entryLine(tt, null, 57, fmt), null);
  assert.equal(P.entryLine(tt, "long", null, fmt), null);
  assert.equal(P.entryLine({ ...tt, avg_long_entry: null }, "long", 56, fmt), null);
  assert.equal(P.entryLine(null, "long", 56, fmt), null);
});

test("shares read as whole percents that add to 100, never a false 0 or 100", () => {
  assert.deepEqual(P.splitPct(71.4), [71, 29]);
  assert.deepEqual(P.splitPct(99.7), [99, 1]);
  assert.deepEqual(P.splitPct(0.2), [1, 99]);
  assert.deepEqual(P.splitPct(100), [100, 0]);
  assert.deepEqual(P.splitPct(0), [0, 100]);
});

test("trader rows", () => {
  const [big, small] = P.toPulse(full).top_traders.traders;
  assert.equal(P.traderLine(big, fmt), "Entry $54.00 · Open +$3.00K");
  assert.equal(P.traderLine(small, fmt), "Entry $58.00 · 3× · Open -$1.20K");
  assert.equal(P.monthLine(small), "This month +$40.0K (+12.5%)");
  assert.equal(P.monthLine({ ...small, month_roi_pct: null }), "This month +$40.0K");
  assert.equal(P.monthLine({ ...small, month_pnl_usd: null }), null);
});

test("the flow bar takes perp trades when there are at least 50, with spot as a line if it has 50 too", () => {
  const p = P.toPulse(full);
  assert.equal(P.FLOW_MIN_TRADES, 50);
  const f = P.pickFlow(p);
  assert.equal(f.bar.kind, "perp");
  assert.equal(f.bar.share, 58);
  assert.equal(f.bar.label, "Perp trades on Hyperliquid, last 12 min");
  assert.equal(f.line, "Spot on Orca SOL/USDC: 61% buys, last 30 min");
  // spot too thin: no line
  const thinSpot = P.toPulse({ ...full, spot_flow: { ...full.spot_flow, trades: 49 } });
  assert.equal(P.pickFlow(thinSpot).bar.kind, "perp");
  assert.equal(P.pickFlow(thinSpot).line, null);
});

test("thin perp flow gives the bar to spot, and the perp line is left out", () => {
  const p = P.toPulse({ ...full, flow: { ...full.flow, trades: 10 }, spot_flow: { ...full.spot_flow, window_minutes: 3, trades: 300 } });
  const f = P.pickFlow(p);
  assert.equal(f.bar.kind, "spot");
  assert.equal(f.bar.label, "Spot trades on Orca SOL/USDC, last 3 min");
  assert.equal(f.bar.share, 61);
  assert.equal(f.line, null);
  assert.equal(P.fromLine(P.toPulse({ flow: { ...full.flow, trades: 10 }, spot_flow: full.spot_flow })), "From CoinGecko");
});

test("neither window has 50 trades (or the count is unknown): no flow bar, only the book", () => {
  const p = P.toPulse({ ...full, top_traders: null, flow: { ...full.flow, trades: 10 }, spot_flow: { ...full.spot_flow, trades: null } });
  assert.deepEqual(P.pickFlow(p), { bar: null, line: null });
  assert.equal(P.pulseView(p).kind, "full", "the book still has something to show");
  assert.equal(P.fromLine(p), "From Hyperliquid");
  const onlyThin = P.toPulse({ flow: { ...full.flow, trades: 10 }, notes: ["Few trades."] });
  assert.deepEqual(P.pulseView(onlyThin), { kind: "note", line: "Few trades." });
  assert.equal(P.fromLine(onlyThin), null);
});

test("the summary sentence never repeats a fact the card already shows", () => {
  const top = "16 of the 50 most profitable Hyperliquid traders this month hold SOL: 4 long, 12 short.";
  const flow = "Sellers took 62% of SOL perp volume over the last 12 minutes (180 trades).";
  const book = "The SOL order book within 1% of price holds more bids than asks, 54% to 46%.";
  // every block shown: no summary
  assert.equal(P.pulseSummary(P.toPulse({ ...full, reading: [top, flow, book] })), null);
  // flow too thin for a bar: a flow reading would add something, but the backend only writes one with enough trades
  const thin = P.toPulse({ ...full, flow: { ...full.flow, trades: 10 }, spot_flow: null, book: null, reading: [top, flow] });
  assert.equal(P.pulseSummary(thin), flow);
  // the book missing from the card: its reading is not a repeat
  assert.equal(P.pulseSummary(P.toPulse({ ...full, book: null, reading: [top, book] })), book);
  // no blocks: the note line, as before
  assert.equal(P.pulseSummary(P.toPulse({ notes: ["Few trades."] })), "Few trades.");
  assert.equal(P.pulseSummary(null), null);
});
