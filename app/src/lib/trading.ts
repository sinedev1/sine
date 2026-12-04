/**
 * Local order maths for the ticket. Pure functions. These are estimates for
 * the screen only: the venue (Phoenix, per docs/VENUE.md) sets the real fee and
 * the real liquidation line, and POST /orders/quote will replace this when it exists.
 *
 * Model, ported from the sine design work (isolated margin, linear contract):
 * - value = margin x amplitude; size = value / entry price
 * - fee = FEE_RATE x value
 * - closes on its own when equity falls to MAINTENANCE_RATE of the value at entry
 */

export type Side = "crest" | "trough";

export const FEE_RATE = 0.0005; // assumed taker fee, 0.05%
export const MAINTENANCE_RATE = 0.005; // assumed maintenance margin, 0.5%
export const MIN_AMPLITUDE = 1;
export const MAX_AMPLITUDE = 20;
/** an amplitude whose closing line sits nearer than this to the price is refused */
export const TOO_CLOSE = 0.01;

export type ErrorKey = "err.noFunds" | "err.sizeZero" | "err.amplitudeMax" | "err.tooClose";

const dir = (side: Side) => (side === "crest" ? 1 : -1);

/** The line where an isolated position closes on its own. */
export function liquidationPrice(p: { side: Side; size: number; entry: number; margin: number }): number {
  if (p.size <= 0) return 0;
  const cushion = (p.margin - MAINTENANCE_RATE * p.size * p.entry) / p.size;
  return Math.max(0, p.entry - dir(p.side) * cushion);
}

/** Price profit at `mark`. */
export function pricePnl(p: { side: Side; size: number; entry: number }, mark: number): number {
  return dir(p.side) * p.size * (mark - p.entry);
}

export type Quote = {
  size: number;
  value: number;
  fee: number;
  entry: number;
  liquidation: number;
  error: ErrorKey | null;
};

/** Everything the ticket shows before you commit. */
export function quote(o: { side: Side; amplitude: number; margin: number; price: number; balance: number }): Quote {
  const margin = Number.isFinite(o.margin) ? o.margin : 0;
  const value = margin * o.amplitude;
  const size = o.price > 0 ? value / o.price : 0;
  const fee = value * FEE_RATE;
  const liquidation = size > 0 ? liquidationPrice({ side: o.side, size, entry: o.price, margin }) : 0;
  let error: ErrorKey | null = null;
  if (o.amplitude > MAX_AMPLITUDE || o.amplitude < MIN_AMPLITUDE) error = "err.amplitudeMax";
  else if (!(margin > 0)) error = "err.sizeZero";
  else if (margin + fee > o.balance + 1e-9) error = "err.noFunds";
  else if (Math.abs(liquidation - o.price) / o.price < TOO_CLOSE) error = "err.tooClose";
  return { size, value, fee, entry: o.price, liquidation, error };
}

/** The most margin the balance allows at this amplitude, fee included, in cents. */
export function maxMargin(balance: number, amplitude: number): number {
  return Math.max(0, Math.floor((balance / (1 + amplitude * FEE_RATE)) * 100) / 100);
}
