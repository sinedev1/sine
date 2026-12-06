/**
 * Pure helpers for the You tab, the Wallet and Settings: what the margin
 * figure means, whether the wallet's figures add up exactly, how often a
 * move of a given size happens on a bell curve, and the limits of the two
 * liquidation thresholds.
 */

/**
 * Maintenance margin used, as a fraction, from the API's `margin_health`
 * (1 − maintenance margin / the collateral that backs it; 0 = at liquidation).
 * Lower is safer; 1 (100%) is where liquidation starts. null when unknown.
 */
export function maintenanceUsed(health: number | null | undefined): number | null {
  if (health == null || !Number.isFinite(health)) return null;
  return Math.min(1, Math.max(0, 1 - health));
}

/**
 * The venue's own risk tier (Phoenix: safe, atRisk, cancellable, liquidatable,
 * backstopLiquidatable, highRisk) as a tone: "ok" when safe or unknown, "warn"
 * when the account no longer covers its initial margin, "critical" once it is
 * liquidatable. No thresholds of our own.
 */
export function riskTierLevel(tier: string | null | undefined): "ok" | "warn" | "critical" {
  if (tier === "atRisk" || tier === "cancellable") return "warn";
  if (tier === "liquidatable" || tier === "backstopLiquidatable" || tier === "highRisk") return "critical";
  return "ok";
}

const CENT = 0.005;

/**
 * Which identity the wallet's figures satisfy to the cent, if any:
 * - "exact": available + margin in use = account value
 * - "withPnl": available + margin in use + unrealized P&L = account value
 * null when neither holds (the venue's own rules, funding or discounts get in the way), so no line is shown.
 */
export function walletIdentity(a: {
  available: number | null | undefined;
  margin: number | null | undefined;
  unrealized: number | null | undefined;
  equity: number | null | undefined;
}): "exact" | "withPnl" | null {
  const { available, margin, unrealized, equity } = a;
  if (available == null || margin == null || equity == null) return null;
  if (Math.abs(available + margin - equity) < CENT) return "exact";
  if (unrealized != null && unrealized !== 0 && Math.abs(available + margin + unrealized - equity) < CENT) return "withPnl";
  return null;
}

/** erfc(x) for x ≥ 0 (Abramowitz and Stegun 7.1.26, error below 1.5e-7). */
function erfc(x: number): number {
  const t = 1 / (1 + 0.3275911 * x);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return poly * Math.exp(-x * x);
}

/**
 * How often a move of at least `sigma` standard deviations (either way) happens
 * on a normal bell curve: "1 day in n" when n is under 1000 days, else "once in
 * n years". Rounded to a friendly number. Real markets have fat tails, so the
 * copy around it says "on a bell curve".
 */
export function sigmaFrequency(sigma: number): { days: number } | { years: number } {
  const p = erfc(Math.max(0, sigma) / Math.SQRT2);
  const n = p > 0 ? 1 / p : Infinity;
  if (n < 1000) {
    const days = n < 10 ? Math.round(n) : n < 100 ? Math.round(n / 5) * 5 : Math.round(n / 10) * 10;
    return { days: Math.max(1, days) };
  }
  const y = n / 365;
  const years = y < 10 ? Math.round(y) : y < 100 ? Math.round(y / 5) * 5 : y < 1000 ? Math.round(y / 50) * 50 : Math.round(y / 1000) * 1000;
  return { years };
}

/**
 * Limits for the two liquidation alert thresholds, so the second alert is
 * always closer to liquidation than the first (critical < warn).
 */
export function liqLimits(warn: number, critical: number, base = { warnMin: 2, warnMax: 50, criticalMin: 1, criticalMax: 30 }) {
  return {
    warn: { min: Math.max(base.warnMin, critical + 1), max: base.warnMax },
    critical: { min: base.criticalMin, max: Math.min(base.criticalMax, warn - 1) },
  };
}

/** An English ordinal for a percentile: 90 → "90th", 51 → "51st", 92 → "92nd", 13 → "13th". */
export function ordinal(n: number): string {
  const v = Math.round(n);
  const teen = v % 100;
  if (teen >= 11 && teen <= 13) return `${v}th`;
  return `${v}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[v % 10] ?? "th"}`;
}

/**
 * What the performance figure on You can say:
 * - "hidden": the hide setting covers it
 * - "total": the return since the account started
 * - "openOnly": no starting point (a live account; the venue does not share deposit history), but open positions have a result
 * - "noHistory": no starting point and nothing open
 */
export function performanceState(p: { hidden: boolean; total: number | null; openPnl: number | null; openCount: number }): "hidden" | "total" | "openOnly" | "noHistory" {
  if (p.hidden) return "hidden";
  if (p.total !== null) return "total";
  if (p.openCount > 0 && p.openPnl !== null) return "openOnly";
  return "noHistory";
}
