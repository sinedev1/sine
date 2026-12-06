/**
 * Small sums about one open position, as plain numbers for the market screen.
 * No imports on purpose, so the tests (test/position-figures.test.mjs) run
 * them in Node.
 */

/**
 * What funding would cost (positive) or pay (negative) this position at the
 * venue's current rate, per hour and per day. `ratePct` is the venue's rate in
 * percent per funding interval of `intervalHours`; a positive rate means longs
 * pay shorts. An estimate: the rate and the position's value both change.
 * Null when a number is missing.
 */
export function fundingEstimate(
  notionalUsd: number | null,
  ratePct: number | null,
  intervalHours: number | null,
  side: "long" | "short",
): { perHour: number; perDay: number } | null {
  if (notionalUsd === null || ratePct === null || intervalHours === null) return null;
  if (!Number.isFinite(notionalUsd) || !Number.isFinite(ratePct) || !(intervalHours > 0)) return null;
  const sign = side === "long" ? 1 : -1;
  const perHour = (Math.abs(notionalUsd) * (ratePct / 100) * sign) / intervalHours;
  return { perHour: perHour === 0 ? 0 : perHour, perDay: perHour === 0 ? 0 : perHour * 24 };
}

/** Within `warnPct` of liquidation (the trader's own warning distance) the position reads as near risk. */
export function nearLiquidation(distancePct: number | null, warnPct: number): boolean {
  return distancePct !== null && Number.isFinite(distancePct) && distancePct <= warnPct;
}
