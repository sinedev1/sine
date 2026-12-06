/**
 * Pure display logic for the Markets tab and the shared position card: signed
 * figures, the funding slot, the list order per filter and the size of the
 * balance figure. No imports, so `npm test` loads it directly.
 */

/** The typographic minus: every negative figure on screen uses it, never the hyphen. */
export const MINUS = "−";

function grouped(v: number, digits: number): string {
  const s = Math.abs(v).toFixed(digits);
  const [whole, frac] = s.split(".");
  const g = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${g}.${frac}` : g;
}

/** Rounds to zero at this precision (so "-0.00" never shows a sign). */
const isZeroAt = (v: number, digits: number) => Math.abs(v) < 0.5 * 10 ** -digits;

/** "+$2.08", "−$2.08", "$0.00". */
export function signedMoney(v: number): string {
  if (isZeroAt(v, 2)) return "$0.00";
  return `${v > 0 ? "+" : MINUS}$${grouped(v, 2)}`;
}

/** "+0.55%", "−0.29%", "0.00%": one convention, sign and figure (colour carries the rest). */
export function signedPct(v: number, digits = 2): string {
  if (isZeroAt(v, digits)) return `${(0).toFixed(digits)}%`;
  return `${v > 0 ? "+" : MINUS}${grouped(v, digits)}%`;
}

/** A dollar amount as USDC, no symbol: "2,880.10 USDC". */
export const usdcText = (v: number): string => `${v < 0 ? MINUS : ""}${grouped(v, 2)} USDC`;

/** -1, 0 or 1 by the figure at this precision: what tint a change takes. */
export const direction = (v: number, digits = 2): -1 | 0 | 1 => (isZeroAt(v, digits) ? 0 : v > 0 ? 1 : -1);

/* ------------------------------------------------------------------ funding */

type VenueFunding = { funding_rate_pct: number; funding_interval_hours: number } | null | undefined;
type FundingSource = { funding_rate_pct: number | null; venue?: VenueFunding };

export type FundingSlot = {
  /** percent per interval, as reported */
  ratePct: number;
  /** the interval in hours when the source states it (the live venue), else null */
  intervalHours: number | null;
  /** who pays: positive funding means longs pay shorts */
  payer: "longs" | "shorts" | null;
  /** percent per hour, when the interval is known: what the Funding filter ranks by */
  perHourPct: number | null;
};

/**
 * The funding a market row shows. The live venue's own rate (stated per
 * interval, Phoenix: every hour) wins; otherwise the cross-venue rate, whose
 * interval differs per venue and is not reported, so none is claimed.
 */
export function fundingSlot(m: FundingSource): FundingSlot | null {
  const v = m.venue;
  if (v && Number.isFinite(v.funding_rate_pct) && v.funding_interval_hours > 0) {
    const r = v.funding_rate_pct;
    return { ratePct: r, intervalHours: v.funding_interval_hours, payer: payerOf(r), perHourPct: r / v.funding_interval_hours };
  }
  const r = m.funding_rate_pct;
  if (typeof r !== "number" || !Number.isFinite(r)) return null;
  return { ratePct: r, intervalHours: null, payer: payerOf(r), perHourPct: null };
}

const payerOf = (r: number): FundingSlot["payer"] => (isZeroAt(r, 4) ? null : r > 0 ? "longs" : "shorts");

/** "+0.0012% / 1h", or "+0.0100%" when the interval is not known. */
export function fundingRateText(f: FundingSlot): string {
  const rate = signedPct(f.ratePct, 4);
  return f.intervalHours === null ? rate : `${rate} / ${f.intervalHours}h`;
}

/* ------------------------------------------------------------------ list order */

export type Sort = "top" | "movers" | "funding";

type Sortable = FundingSource & { change_24h_pct: number | null; facts?: { market_cap_rank?: number | null } | null };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Biggest first by size of a figure; markets without it keep their order at the end. */
function byAbs<M>(list: M[], pick: (m: M) => number | null): M[] {
  return list
    .map((m, i) => ({ m, i, v: pick(m) }))
    .sort((a, b) => (a.v === null ? (b.v === null ? a.i - b.i : 1) : b.v === null ? -1 : Math.abs(b.v) - Math.abs(a.v) || a.i - b.i))
    .map((x) => x.m);
}

/**
 * Top: market cap rank (1 first) when known, else the order the backend sends.
 * Movers: the largest 24h move first, up or down.
 * Funding: the venue's hourly rate, largest either way first; then markets with
 * only a cross-venue rate (interval unknown, so not mixed into the hourly
 * order), largest first; then markets with none.
 */
export function sortMarkets<M extends Sortable>(list: M[], sort: Sort): M[] {
  if (sort === "movers") return byAbs(list, (m) => num(m.change_24h_pct));
  if (sort === "funding") {
    const slots = list.map((m) => ({ m, f: fundingSlot(m) }));
    const hourly = byAbs(
      slots.filter((x) => x.f?.perHourPct != null),
      (x) => x.f!.perHourPct,
    );
    const other = byAbs(
      slots.filter((x) => x.f?.perHourPct == null),
      (x) => x.f?.ratePct ?? null,
    );
    return [...hourly, ...other].map((x) => x.m);
  }
  const rank = (m: M) => num(m.facts?.market_cap_rank);
  return list
    .map((m, i) => ({ m, i, r: rank(m) }))
    .sort((a, b) => (a.r !== null && b.r !== null ? a.r - b.r || a.i - b.i : a.r !== null ? -1 : b.r !== null ? 1 : a.i - b.i))
    .map((x) => x.m);
}

/* ------------------------------------------------------------------ the balance figure */

/**
 * The font size for the balance so the whole figure fits `width` on one line:
 * `max` while it fits, shrinking for six- and seven-digit balances, never
 * below `min`. The cents are set at `fractionScale` of the size. Glyph width
 * is estimated at 0.6 em for digits and 0.3 em for separators.
 */
export function fitBalanceSize(whole: string, fraction: string, width: number, max = 40, min = 26, fractionScale = 0.7): number {
  if (!(width > 0)) return max;
  const em = (s: string) => [...s].reduce((w, ch) => w + (/[0-9$]/.test(ch) ? 0.6 : 0.3), 0);
  const units = em(whole) + em(fraction) * fractionScale;
  if (units <= 0) return max;
  return Math.max(min, Math.min(max, Math.floor(width / units)));
}
