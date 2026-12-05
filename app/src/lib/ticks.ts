/**
 * Round values for a chart's price guides: steps of 1, 2, 2.5 or 5 times a
 * power of ten, so the axis reads $0.18 / $0.19 or $96,400 / $96,500 rather
 * than whatever min..max divides into. Pure functions: covered by
 * test/ticks.test.mjs.
 */

/** The nice step (1, 2, 2.5 or 5 × 10^n) at or above span / divisions. */
export function niceStep(span: number, divisions: number): number {
  const raw = Math.abs(span) / Math.max(1, divisions);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  // a little slack so float noise (0.30000000000000004) does not jump a step
  const nice = f <= 1 + 1e-9 ? 1 : f <= 2 + 1e-9 ? 2 : f <= 2.5 + 1e-9 ? 2.5 : f <= 5 + 1e-9 ? 5 : 10;
  return nice * mag;
}

/** Decimals that show a step exactly: 0.005 → 3, 0.0025 → 4, 50 → 0. */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  for (let d = 0; d <= 10; d++) {
    const scaled = step * 10 ** d;
    if (Math.round(scaled) >= 1 && Math.abs(scaled - Math.round(scaled)) < 1e-6 * scaled) return d;
  }
  return 10;
}

export type Ticks = { values: number[]; step: number; decimals: number };

/**
 * Round guide values inside [min, max]: about `divisions` steps across the
 * range, so two to five guides. Values are rounded to the step's decimals,
 * free of float noise. An empty or broken range gives no guides.
 */
export function niceTicks(min: number, max: number, divisions = 4): Ticks {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  let step = niceStep(hi - lo, divisions);
  if (step === 0) return { values: [], step: 0, decimals: 2 };
  // fewer than three guides: one nice step down (at most about five then)
  if (Math.floor(hi / step + 1e-9) - Math.ceil(lo / step - 1e-9) + 1 < 3) step = smallerStep(step);
  const decimals = stepDecimals(step);
  const first = Math.ceil(lo / step - 1e-9);
  const last = Math.floor(hi / step + 1e-9);
  const values: number[] = [];
  for (let k = first; k <= last && values.length < 12; k++) values.push(Number((k * step).toFixed(decimals)));
  return { values, step, decimals };
}

/** The nice step below this one: 1 → 0.5, 2 → 1, 2.5 → 2, 5 → 2.5 (times the same power of ten). */
function smallerStep(step: number): number {
  const mag = 10 ** Math.floor(Math.log10(step) + 1e-9);
  const f = Math.round((step / mag) * 10) / 10;
  return f <= 1 ? 0.5 * mag : f <= 2 ? 1 * mag : f <= 2.5 ? 2 * mag : 2.5 * mag;
}
