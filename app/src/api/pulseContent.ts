/**
 * The market's Pulse: GET /markets/:symbol/pulse, read here in one place.
 *
 * Who is long and short among Hyperliquid's top traders, the perp order flow
 * and the order book lean, spot flow from one DEX pool, and up to three plain
 * sentences the backend has already written. Every block can be null.
 *
 * Not in schema.d.ts yet: typed by hand and read defensively. A block missing
 * a figure it needs is dropped (null); an optional figure that does not parse
 * is null; a trader row that does not parse is left out. A share is taken from
 * the backend, or worked out from the two dollar figures it gives; nothing
 * else is computed and nothing is made up.
 *
 * Pure functions, no React: covered by test/pulse.test.mjs.
 */
import { compactUsd, pctFromPct } from "../lib/format";
import { t as s } from "../strings";

export type PulseSide = "long" | "short";

export type PulseTrader = {
  rank: number;
  address: string;
  label: string;
  side: PulseSide;
  size_usd: number;
  entry_price: number | null;
  leverage: number | null;
  open_pnl_usd: number | null;
  liquidation_price: number | null;
  month_pnl_usd: number | null;
  month_roi_pct: number | null;
  account_value_usd: number | null;
};

export type PulseTopTraders = {
  source: string;
  as_of: number | null;
  cohort_size: number;
  cohort_rule: string;
  long_count: number;
  short_count: number;
  flat_count: number;
  long_usd: number | null;
  short_usd: number | null;
  /** 0 to 100, the share of position value that is long */
  long_share_pct: number | null;
  avg_long_entry: number | null;
  avg_short_entry: number | null;
  traders: PulseTrader[];
};

export type PulseFlow = {
  source: string;
  window_minutes: number;
  trades: number | null;
  buy_usd: number;
  sell_usd: number;
  buy_share_pct: number | null;
  largest: { side: "buy" | "sell"; usd: number; price: number | null; at: number | null } | null;
};

export type PulseBook = {
  source: string;
  within_pct: number;
  bid_usd: number;
  ask_usd: number;
  bid_share_pct: number | null;
  spread_bps: number | null;
};

export type PulseSpotFlow = {
  source: string;
  pool: string;
  window_minutes: number;
  trades: number | null;
  buy_usd: number;
  sell_usd: number;
  buy_share_pct: number | null;
};

export type PulseCrowd = {
  source: string;
  funding_rate_hourly_pct: number | null;
  funding_apr_pct: number | null;
  open_interest_usd: number | null;
  day_volume_usd: number | null;
};

export type MarketPulse = {
  symbol: string;
  /** epoch ms, or null */
  as_of: number | null;
  top_traders: PulseTopTraders | null;
  flow: PulseFlow | null;
  book: PulseBook | null;
  spot_flow: PulseSpotFlow | null;
  crowd: PulseCrowd | null;
  reading: string[];
  notes: string[];
  attribution: string;
};

/* ------------------------------------------------------------------ reading the body */

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : null);

/** A finite number (or a numeric string), else null. */
export const num = (x: unknown): number | null => {
  const v = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(v) ? v : null;
};
const nonNeg = (x: unknown): number | null => {
  const v = num(x);
  return v !== null && v >= 0 ? v : null;
};
const count = (x: unknown): number | null => {
  const v = nonNeg(x);
  return v !== null ? Math.round(v) : null;
};
const pct100 = (x: unknown): number | null => {
  const v = num(x);
  return v !== null && v >= 0 && v <= 100 ? v : null;
};
const positive = (x: unknown): number | null => {
  const v = num(x);
  return v !== null && v > 0 ? v : null;
};
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() !== "" ? x.trim() : null);
const time = (x: unknown): number | null => {
  if (typeof x !== "string") return null;
  const ms = Date.parse(x);
  return Number.isFinite(ms) ? ms : null;
};
const strings = (x: unknown, max = Infinity): string[] =>
  Array.isArray(x) ? x.map(str).filter((v): v is string => v !== null).slice(0, max) : [];

/** The backend's share when it gives one (0 to 100), else worked out from the two sides' dollars; null when neither works. */
export function shareOf(given: unknown, a: number | null, b: number | null): number | null {
  const g = pct100(given);
  if (g !== null) return g;
  if (a === null || b === null || a < 0 || b < 0 || a + b <= 0) return null;
  return (a / (a + b)) * 100;
}

/** "0x12ab…9f3c" from an address, when the backend sends no label. */
export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

const sideOf = (x: unknown): PulseSide | null => {
  const v = typeof x === "string" ? x.toLowerCase() : "";
  return v === "long" ? "long" : v === "short" ? "short" : null;
};

export function parseTrader(raw: unknown, index = 0): PulseTrader | null {
  const x = obj(raw);
  if (!x) return null;
  const side = sideOf(x.side);
  const size = positive(x.size_usd);
  const address = str(x.address) ?? "";
  const label = str(x.label) ?? (address ? shortAddress(address) : null);
  if (!side || size === null || !label) return null;
  return {
    rank: count(x.rank) ?? index + 1,
    address,
    label,
    side,
    size_usd: size,
    entry_price: positive(x.entry_price),
    leverage: positive(x.leverage),
    open_pnl_usd: num(x.open_pnl_usd),
    liquidation_price: positive(x.liquidation_price),
    month_pnl_usd: num(x.month_pnl_usd),
    month_roi_pct: num(x.month_roi_pct),
    account_value_usd: nonNeg(x.account_value_usd),
  };
}

function parseTopTraders(raw: unknown): PulseTopTraders | null {
  const x = obj(raw);
  if (!x) return null;
  const cohort = count(x.cohort_size);
  const long = count(x.long_count);
  const short = count(x.short_count);
  if (cohort === null || cohort === 0 || long === null || short === null) return null;
  const longUsd = nonNeg(x.long_usd);
  const shortUsd = nonNeg(x.short_usd);
  const rows = Array.isArray(x.traders) ? x.traders : [];
  const traders = rows
    .map((r, i) => parseTrader(r, i))
    .filter((r): r is PulseTrader => r !== null)
    .sort((a, b) => b.size_usd - a.size_usd)
    .slice(0, 10);
  return {
    source: str(x.source) ?? "Hyperliquid",
    as_of: time(x.as_of),
    cohort_size: cohort,
    cohort_rule: str(x.cohort_rule) ?? "",
    long_count: long,
    short_count: short,
    flat_count: count(x.flat_count) ?? 0,
    long_usd: longUsd,
    short_usd: shortUsd,
    long_share_pct: shareOf(x.long_share_pct, longUsd, shortUsd),
    avg_long_entry: positive(x.avg_long_entry),
    avg_short_entry: positive(x.avg_short_entry),
    traders,
  };
}

function parseFlow(raw: unknown): PulseFlow | null {
  const x = obj(raw);
  if (!x) return null;
  const win = positive(x.window_minutes);
  const buy = nonNeg(x.buy_usd);
  const sell = nonNeg(x.sell_usd);
  if (win === null || buy === null || sell === null) return null;
  const share = shareOf(x.buy_share_pct, buy, sell);
  if (share === null) return null;
  const l = obj(x.largest);
  const lSide = l && (l.side === "buy" || l.side === "sell") ? l.side : null;
  const lUsd = l ? positive(l.usd) : null;
  return {
    source: str(x.source) ?? "Hyperliquid",
    window_minutes: win,
    trades: count(x.trades),
    buy_usd: buy,
    sell_usd: sell,
    buy_share_pct: share,
    largest: l && lSide && lUsd !== null ? { side: lSide, usd: lUsd, price: positive(l.price), at: time(l.at) } : null,
  };
}

function parseBook(raw: unknown): PulseBook | null {
  const x = obj(raw);
  if (!x) return null;
  const within = positive(x.within_pct);
  const bid = nonNeg(x.bid_usd);
  const ask = nonNeg(x.ask_usd);
  if (within === null || bid === null || ask === null) return null;
  const share = shareOf(x.bid_share_pct, bid, ask);
  if (share === null) return null;
  return { source: str(x.source) ?? "Hyperliquid", within_pct: within, bid_usd: bid, ask_usd: ask, bid_share_pct: share, spread_bps: nonNeg(x.spread_bps) };
}

function parseSpot(raw: unknown): PulseSpotFlow | null {
  const x = obj(raw);
  if (!x) return null;
  const pool = str(x.pool);
  const win = positive(x.window_minutes);
  const buy = nonNeg(x.buy_usd);
  const sell = nonNeg(x.sell_usd);
  if (!pool || win === null || buy === null || sell === null) return null;
  const share = shareOf(x.buy_share_pct, buy, sell);
  if (share === null) return null;
  return { source: str(x.source) ?? "CoinGecko", pool, window_minutes: win, trades: count(x.trades), buy_usd: buy, sell_usd: sell, buy_share_pct: share };
}

function parseCrowd(raw: unknown): PulseCrowd | null {
  const x = obj(raw);
  if (!x) return null;
  const c: PulseCrowd = {
    source: str(x.source) ?? "Hyperliquid",
    funding_rate_hourly_pct: num(x.funding_rate_hourly_pct),
    funding_apr_pct: num(x.funding_apr_pct),
    open_interest_usd: nonNeg(x.open_interest_usd),
    day_volume_usd: nonNeg(x.day_volume_usd),
  };
  return c.funding_rate_hourly_pct === null && c.funding_apr_pct === null && c.open_interest_usd === null && c.day_volume_usd === null ? null : c;
}

/** The body of GET /markets/:symbol/pulse, or null when it is not an object at all. */
export function toPulse(raw: unknown, symbol = ""): MarketPulse | null {
  const x = obj(raw);
  if (!x) return null;
  return {
    symbol: str(x.symbol) ?? symbol,
    as_of: time(x.as_of),
    top_traders: parseTopTraders(x.top_traders),
    flow: parseFlow(x.flow),
    book: parseBook(x.book),
    spot_flow: parseSpot(x.spot_flow),
    crowd: parseCrowd(x.crowd),
    reading: strings(x.reading, 3),
    notes: strings(x.notes),
    attribution: str(x.attribution) ?? "",
  };
}

/* ------------------------------------------------------------------ what the card shows */

/**
 * What the card does with an answer: `full` with any block to draw (a flow
 * window too thin for pickFlow does not count), `note`
 * with no block but a sentence to say (the first reading, else the first
 * note), `hide` with nothing.
 */
export function pulseView(p: MarketPulse | null): { kind: "hide" } | { kind: "note"; line: string } | { kind: "full" } {
  if (!p) return { kind: "hide" };
  const f = pickFlow(p);
  if (p.top_traders || (p.book && p.book.bid_share_pct !== null) || f.bar) return { kind: "full" };
  const line = p.reading[0] ?? p.notes[0] ?? null;
  return line ? { kind: "note", line } : { kind: "hide" };
}

/** What a backend reading sentence is about, by its wording (see backend pulseReading). */
function readingTopic(line: string): "top" | "flow" | "book" | null {
  if (/most profitable|top traders/i.test(line)) return "top";
  if (/order book|\bbids?\b|\basks?\b/i.test(line)) return "book";
  if (/buyers|sellers|trades\)|volume/i.test(line)) return "flow";
  return null;
}

/**
 * The card's summary sentence, said once: with no block, the note line; with
 * blocks, the first reading about flow or the book whose fact the card does
 * not already show as a bar or line, else none (a reading about top traders
 * repeats the top traders block).
 */
export function pulseSummary(p: MarketPulse | null): string | null {
  const v = pulseView(p);
  if (v.kind === "note") return v.line;
  if (v.kind === "hide" || !p) return null;
  const f = pickFlow(p);
  const flowShown = !!(f.bar || f.line);
  const bookShown = !!p.book && p.book.bid_share_pct !== null;
  for (const line of p.reading) {
    const topic = readingTopic(line);
    if (topic === "flow" && !flowShown) return line;
    if (topic === "book" && !bookShown) return line;
  }
  return null;
}

/** Whole percent, never 0 or 100 unless it really is: a 99.6 share reads 99, not 100. */
export function wholePct(v: number): number {
  const r = Math.round(v);
  if (r === 0 && v > 0) return 1;
  if (r === 100 && v < 100) return 99;
  return r;
}

/** A pair of whole shares that add to 100. */
export const splitPct = (share: number): [number, number] => {
  const a = wholePct(share);
  return [a, 100 - a];
};

/** "12 min", "4 h", "90 min" */
export function windowText(minutes: number): string {
  const m = Math.round(minutes);
  return m >= 60 && m % 60 === 0 ? s("pulse.hours", { n: m / 60 }) : s("pulse.min", { n: m });
}

/** "22 long · 9 short of the top 50 on Hyperliquid" */
export const topCountLine = (tt: PulseTopTraders) => s("pulse.topCount", { long: tt.long_count, short: tt.short_count, n: tt.cohort_size, source: tt.source });

/**
 * "Top longs entered at $54.80 on average. You entered at $56.17.", for the
 * side the trader holds, when that side's average is known. Facts only.
 */
export function entryLine(tt: PulseTopTraders | null, side: PulseSide | null, entry: number | null, fmt: (v: number) => string): string | null {
  if (!tt || !side || entry === null || !(entry > 0)) return null;
  const avg = side === "long" ? tt.avg_long_entry : tt.avg_short_entry;
  if (avg === null) return null;
  return s(side === "long" ? "pulse.entryLong" : "pulse.entryShort", { avg: fmt(avg), yours: fmt(entry) });
}

/** "Bids 54% · Asks 46% within 1% of the price" */
export function bookLine(b: PulseBook): string | null {
  if (b.bid_share_pct === null) return null;
  const [bid, ask] = splitPct(b.bid_share_pct);
  return s("pulse.book", { bids: bid, asks: ask, within: trimPct(b.within_pct) });
}

/** "Spot on Orca SOL/USDC: 61% buys, last 30 min" */
export function spotLine(f: PulseSpotFlow): string | null {
  if (f.buy_share_pct === null) return null;
  return s("pulse.spot", { pool: f.pool, pct: splitPct(f.buy_share_pct)[0], w: windowText(f.window_minutes) });
}

/**
 * Fewer trades than this in a window and the buy/sell split says little
 * (Hyperliquid's perp window often holds about 10 trades): it is not shown.
 */
export const FLOW_MIN_TRADES = 50;

const enough = (f: { trades: number | null; buy_share_pct: number | null } | null): boolean =>
  !!f && f.buy_share_pct !== null && f.trades !== null && f.trades >= FLOW_MIN_TRADES;

export type FlowBar = { kind: "perp" | "spot"; share: number; label: string };

/**
 * Which trades the order flow bar shows, and the one line for the other:
 * the bar takes perp `flow` when it has at least FLOW_MIN_TRADES trades, else
 * `spot_flow` when that does. The other one shows as a line only if it also
 * has enough, which (perp being preferred) can only be spot under a perp bar. With an unknown trade count a window counts as too thin.
 */
export function pickFlow(p: Pick<MarketPulse, "flow" | "spot_flow">): { bar: FlowBar | null; line: string | null } {
  const perp = enough(p.flow) ? p.flow : null;
  const spot = enough(p.spot_flow) ? p.spot_flow : null;
  const perpBar = (f: PulseFlow): FlowBar => ({ kind: "perp", share: f.buy_share_pct!, label: s("pulse.barPerp", { source: f.source, w: windowText(f.window_minutes) }) });
  const spotBar = (f: PulseSpotFlow): FlowBar => ({ kind: "spot", share: f.buy_share_pct!, label: s("pulse.barSpot", { pool: f.pool, w: windowText(f.window_minutes) }) });
  if (perp) return { bar: perpBar(perp), line: spot ? spotLine(spot) : null };
  if (spot) return { bar: spotBar(spot), line: null };
  return { bar: null, line: null };
}

/** 1 → "1", 0.5 → "0.5", 2.25 → "2.25" */
const trimPct = (v: number) => String(Number(v.toFixed(2)));

/** The sources on the card, in order, once each: "Hyperliquid and CoinGecko". */
export function sourcesOf(p: MarketPulse): string[] {
  const out: string[] = [];
  // only blocks the card shows: a flow window too thin to show is not a source of anything on screen
  const shown = [p.top_traders, enough(p.flow) ? p.flow : null, p.book, enough(p.spot_flow) ? p.spot_flow : null];
  for (const b of shown) if (b && !out.includes(b.source)) out.push(b.source);
  return out;
}

/** "From Hyperliquid and CoinGecko", or null with none. */
export function fromLine(p: MarketPulse): string | null {
  const src = sourcesOf(p);
  if (src.length === 0) return null;
  const list = src.length === 1 ? src[0] : `${src.slice(0, -1).join(", ")}${s("pulse.and")}${src[src.length - 1]}`;
  return s("pulse.from", { sources: list });
}

/** The question "Ask the agent" sends: about top traders when there are some, else about the flow. */
export const askQuestion = (market: string, p: MarketPulse | null) =>
  p?.top_traders ? s("pulse.askTop", { market }) : s("pulse.askFlow", { market });

/** "+$1.2K", "-$300" */
export const signedUsd = (v: number) => (v > 0 ? `+${compactUsd(v)}` : compactUsd(v));

/** A trader's second line: "Entry $54.80 · 5× · Open +$1.2K". */
export function traderLine(tr: PulseTrader, fmt: (v: number) => string): string {
  return [
    tr.entry_price !== null ? s("pulse.tEntry", { price: fmt(tr.entry_price) }) : null,
    tr.leverage !== null ? s("pulse.tLev", { x: Number(tr.leverage.toFixed(1)) }) : null,
    tr.open_pnl_usd !== null ? s("pulse.tOpen", { pnl: signedUsd(tr.open_pnl_usd) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "This month +$40K (+12.5%)", or null with no month figure. */
export function monthLine(tr: PulseTrader): string | null {
  if (tr.month_pnl_usd === null) return null;
  const pnl = signedUsd(tr.month_pnl_usd);
  if (tr.month_roi_pct === null) return s("pulse.tMonth", { pnl });
  const r = tr.month_roi_pct;
  return s("pulse.tMonthRoi", { pnl, pct: `${r > 0 ? "+" : r < 0 ? "-" : ""}${pctFromPct(Math.abs(r), 1)}` });
}
