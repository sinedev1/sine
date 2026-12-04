/**
 * PLACEHOLDER price series for the stage.
 *
 * The backend has no price history endpoint yet (see STATUS.md, "Needs from backend").
 * Until it does, the stage draws an illustrative line: a sum of a few true sines with
 * phases seeded by the market, scaled by the market's own typical move, that ends
 * exactly at the real current price (and, for the 1 day view, starts at the real
 * price 24 hours ago from change_24h_pct). The screen labels it as illustrative.
 */

export type TimeframeId = "15m" | "1h" | "1d";

export const TIMEFRAMES: { id: TimeframeId; ms: number; samples: number; ago: string }[] = [
  { id: "15m", ms: 15 * 60_000, samples: 180, ago: "15 minutes ago" },
  { id: "1h", ms: 60 * 60_000, samples: 240, ago: "1 hour ago" },
  { id: "1d", ms: 24 * 60 * 60_000, samples: 288, ago: "1 day ago" },
];

export const timeframeById = (id: TimeframeId) => TIMEFRAMES.find((x) => x.id === id) ?? TIMEFRAMES[0];

export type SeriesPoint = { t: number; price: number; centre: number };

function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 2 ** 32;
}

export function placeholderSeries(o: {
  symbol: string;
  timeframe: TimeframeId;
  now: number;
  price: number;
  change24hPct: number | null;
  typicalDailyMovePct: number | null;
}): SeriesPoint[] {
  const tf = timeframeById(o.timeframe);
  const N = tf.samples;
  const seed = seedOf(o.symbol + o.timeframe);
  const daily = (o.typicalDailyMovePct ?? 2) / 100;
  // a move over the window scales with the square root of time
  const scale = o.price * daily * Math.sqrt(tf.ms / 86_400_000);
  const start = o.timeframe === "1d" && o.change24hPct !== null ? o.price / (1 + o.change24hPct / 100) : null;
  const comps = [
    { k: 1.3, a: 0.55 },
    { k: 2.7, a: 0.3 },
    { k: 5.1, a: 0.16 },
    { k: 9.3, a: 0.07 },
  ].map((c, i) => ({ ...c, p: 2 * Math.PI * ((seed * (i + 3) * 7.31) % 1) }));
  const wave = (u: number) => comps.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.k * u + c.p), 0);
  const w0 = wave(0);
  const w1 = wave(1);
  const out: SeriesPoint[] = [];
  for (let i = 0; i < N; i++) {
    const u = i / (N - 1);
    // shape that is 0 at both ends, plus a straight drift from start to now
    const shape = (wave(u) - (w0 + (w1 - w0) * u)) * scale;
    const from = start ?? o.price - (w1 - w0) * scale * 0.6;
    const drift = from + (o.price - from) * u;
    const price = drift + shape;
    // centre: the same drift with a much gentler swing, so the line wanders round it
    const centre = drift + shape * 0.15 - (1 - u) * scale * 0.08;
    out.push({ t: o.now - tf.ms + u * tf.ms, price, centre });
  }
  out[N - 1].price = o.price;
  return out;
}

/**
 * The real line from GET /markets/:symbol/history: price is the line, index the
 * centre. Where the index is not available the centre is drawn flat at the spot
 * price (as the API asks). The last point is pinned to the price now so the
 * line ends where the big price says.
 */
export function historySeries(points: { t: string; price: number; index: number | null }[], priceNow: number | null): SeriesPoint[] {
  const out = points
    .map((p) => ({ t: Date.parse(p.t), price: p.price, centre: p.index ?? Number.NaN }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.price));
  if (out.length === 0) return out;
  const spot = priceNow ?? out[out.length - 1].price;
  for (const p of out) if (!Number.isFinite(p.centre)) p.centre = spot;
  if (priceNow !== null) out[out.length - 1] = { ...out[out.length - 1], price: priceNow };
  return out;
}

/** About 48 evenly picked prices for a sparkline. */
export function thin(values: number[], n = 48): number[] {
  if (values.length <= n) return values;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(values[Math.round((i * (values.length - 1)) / (n - 1))]);
  return out;
}
