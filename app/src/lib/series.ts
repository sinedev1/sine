/**
 * Price series for the line chart, from real prices only (GET
 * /markets/:symbol/history). With no history the market screen says there is
 * no chart data; nothing here invents a line.
 */

export type TimeframeId = "15m" | "1h" | "1d";

export const TIMEFRAMES: { id: TimeframeId; ms: number; samples: number; ago: string }[] = [
  { id: "15m", ms: 15 * 60_000, samples: 180, ago: "15 minutes ago" },
  { id: "1h", ms: 60 * 60_000, samples: 240, ago: "1 hour ago" },
  { id: "1d", ms: 24 * 60 * 60_000, samples: 288, ago: "1 day ago" },
];

export const timeframeById = (id: TimeframeId) => TIMEFRAMES.find((x) => x.id === id) ?? TIMEFRAMES[0];

export type SeriesPoint = { t: number; price: number; centre: number };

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
