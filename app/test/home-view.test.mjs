// Unit tests for the Markets tab's display logic (src/lib/homeView.ts).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";

const H = await import("../src/lib/homeView.ts");
const M = "−";

test("signed money and percent use the typographic minus and no sign at zero", () => {
  assert.equal(H.signedMoney(-2.08), `${M}$2.08`);
  assert.equal(H.signedMoney(1234.5), "+$1,234.50");
  assert.equal(H.signedMoney(-0.001), "$0.00");
  assert.equal(H.signedPct(0.55), "+0.55%");
  assert.equal(H.signedPct(-0.29), `${M}0.29%`);
  assert.equal(H.signedPct(0.004), "0.00%");
  assert.equal(H.signedPct(-5.123, 1), `${M}5.1%`);
  assert.equal(H.usdcText(2880.1), "2,880.10 USDC");
  assert.equal(H.direction(-0.004), 0);
  assert.equal(H.direction(-0.3), -1);
});

test("funding prefers the venue's stated interval and says who pays", () => {
  const venue = H.fundingSlot({ funding_rate_pct: 0.01, venue: { funding_rate_pct: 0.0012, funding_interval_hours: 1 } });
  assert.deepEqual(venue, { ratePct: 0.0012, intervalHours: 1, payer: "longs", perHourPct: 0.0012 });
  assert.equal(H.fundingRateText(venue), "+0.0012% / 1h");

  const cross = H.fundingSlot({ funding_rate_pct: -0.003, venue: null });
  assert.equal(cross.intervalHours, null);
  assert.equal(cross.payer, "shorts");
  assert.equal(H.fundingRateText(cross), `${M}0.0030%`);

  assert.equal(H.fundingSlot({ funding_rate_pct: null, venue: null }), null);
  assert.equal(H.fundingSlot({ funding_rate_pct: 0, venue: null }).payer, null);
});

test("each filter orders the list by its own figure", () => {
  const list = [
    { s: "A", change_24h_pct: 1, funding_rate_pct: 0.05, venue: null, facts: { market_cap_rank: 3 } },
    { s: "B", change_24h_pct: -7, funding_rate_pct: null, venue: { funding_rate_pct: 0.0001, funding_interval_hours: 1 }, facts: { market_cap_rank: 1 } },
    { s: "C", change_24h_pct: null, funding_rate_pct: 0.2, venue: { funding_rate_pct: -0.004, funding_interval_hours: 1 }, facts: null },
    { s: "D", change_24h_pct: 3, funding_rate_pct: null, venue: null, facts: { market_cap_rank: 2 } },
  ];
  const ids = (sort) => H.sortMarkets(list, sort).map((m) => m.s).join("");
  assert.equal(ids("top"), "BDAC"); // ranked first, unranked after in sent order
  assert.equal(ids("movers"), "BDAC"); // |-7| > 3 > 1, no change last
  assert.equal(ids("funding"), "CBAD"); // venue hourly first, then cross-venue, then none
});

test("the balance shrinks only when a long figure would not fit", () => {
  assert.equal(H.fitBalanceSize("$44", ".01", 295), 40);
  const big = H.fitBalanceSize("$1,234,567", ".89", 230);
  assert.ok(big < 40 && big >= 26, String(big));
  assert.equal(H.fitBalanceSize("$1,234,567,890", ".89", 100), 26);
  assert.equal(H.fitBalanceSize("$44", ".01", 0), 40);
});
