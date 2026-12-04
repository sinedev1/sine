/**
 * Isolated-margin perp maths shared by the paper adapter (and Phoenix quote estimates).
 *
 * Equity of a position = collateral - funding paid + price P&L.
 * It is liquidated when equity falls to the maintenance margin (mmr x notional at mark).
 */
import type { Side } from '../types.js';

export const dirOf = (side: Side) => (side === 'long' ? 1 : -1);

export function pricePnl(side: Side, entry: number, size: number, mark: number): number {
  return size * (mark - entry) * dirOf(side);
}

export function equity(side: Side, entry: number, size: number, collateral: number, fundingPaid: number, mark: number) {
  return collateral - fundingPaid + pricePnl(side, entry, size, mark);
}

export function maintenanceMargin(size: number, mark: number, mmr: number) {
  return size * mark * mmr;
}

/**
 * Price at which equity equals maintenance margin. netCollateral = collateral - funding paid.
 *   long:  C + s(P - E) = m s P  =>  P = (E - C/s) / (1 - m)
 *   short: C + s(E - P) = m s P  =>  P = (E + C/s) / (1 + m)
 * A long that can never be liquidated (C >= s E) returns 0.
 */
export function liquidationPrice(side: Side, entry: number, size: number, netCollateral: number, mmr: number): number {
  if (size <= 0) return 0;
  if (side === 'long') return Math.max(0, (entry - netCollateral / size) / (1 - mmr));
  return (entry + netCollateral / size) / (1 + mmr);
}

/** Percent the price can still move against the position before liquidation (negative once past it). */
export function liqDistancePct(side: Side, mark: number, liq: number): number {
  if (!mark) return 0;
  return ((mark - liq) / mark) * 100 * dirOf(side);
}

/** Margin health: 1 = no maintenance margin used, 0 = at or past liquidation. */
export function marginHealth(eq: number, maintenance: number): number {
  if (eq <= 0) return 0;
  return Math.max(0, Math.min(1, 1 - maintenance / eq));
}

export function isLiquidatable(side: Side, mark: number, liq: number): boolean {
  return side === 'long' ? mark <= liq : mark >= liq;
}
