/* Ported from the sine brand (brand/wave.ts, 3 Dec 2026). Same maths, so the app draws the same curves as the brand. */
/**
 * sine / wave.ts
 *
 * The wave device, as maths. Every function here returns SVG path data
 * ("d" strings) built from the real functions sin, cos and tan, so a curve
 * drawn by the app, the trailer and the posters is always the same curve.
 *
 * How curves are built: the function is sampled at evenly spaced points and
 * each span is joined with a cubic Bezier whose handles come from the true
 * derivative (cubic Hermite interpolation). With 8 spans per period the
 * error is under 0.05% of the amplitude, so it is visually exact and the
 * path stays small.
 *
 * Plain TypeScript with erasable types only: it runs in Vite, in Remotion,
 * and directly in Node 23.6+ (node scripts/generate.mjs imports it).
 *
 * Units: everything is in SVG user units (px). Angles are radians.
 * SVG y points down, so a positive amplitude draws the crest UP the screen.
 */

export type Point = { x: number; y: number };

export type WaveOptions = {
  /** left edge of the curve */
  x0: number;
  /** right edge of the curve */
  x1: number;
  /** the centre line (y of the rest position) */
  y: number;
  /** height of the crest above the centre line, px. Leverage = amplitude. */
  amplitude: number;
  /** length of one full period, px */
  wavelength: number;
  /** phase offset in radians. Positive shifts the wave left. */
  phase?: number;
  /** Bezier spans per period. Default 8. Raise for huge print sizes. */
  spansPerPeriod?: number;
};

export type TangentOptions = WaveOptions & {
  /** vertical half-height of the frame. Branches are cut where |y| reaches it. */
  clip: number;
};

/** Round to 2 decimals and drop trailing zeros, to keep paths short. */
export const n = (v: number): string => {
  const r = Math.round(v * 100) / 100;
  return (Object.is(r, -0) ? 0 : r).toString();
};

/**
 * Generic curve: y = f(x) between x0 and x1, joined with Hermite Beziers.
 * f returns the value, df the derivative dy/dx (both in screen units).
 * Returns a path that starts with M (or continues with L if `join` is set).
 */
export function functionPath(
  f: (x: number) => number,
  df: (x: number) => number,
  x0: number,
  x1: number,
  spans: number,
  join = false,
): string {
  const count = Math.max(1, Math.ceil(spans));
  const h = (x1 - x0) / count;
  let d = `${join ? "L" : "M"}${n(x0)} ${n(f(x0))}`;
  for (let i = 0; i < count; i++) {
    const a = x0 + i * h;
    const b = a + h;
    const ya = f(a);
    const yb = f(b);
    const c1x = a + h / 3;
    const c1y = ya + (df(a) * h) / 3;
    const c2x = b - h / 3;
    const c2y = yb - (df(b) * h) / 3;
    d += `C${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(b)} ${n(yb)}`;
  }
  return d;
}

/** y = y0 - A sin(kx + phase), the brand wave. */
export function sinePath(o: WaveOptions): string {
  const k = (2 * Math.PI) / o.wavelength;
  const p = o.phase ?? 0;
  const spans = ((o.x1 - o.x0) / o.wavelength) * (o.spansPerPeriod ?? 8);
  return functionPath(
    (x) => o.y - o.amplitude * Math.sin(k * (x - o.x0) + p),
    (x) => -o.amplitude * k * Math.cos(k * (x - o.x0) + p),
    o.x0,
    o.x1,
    Math.max(2, spans),
  );
}

/** y = y0 - A cos(kx + phase). Same as sine shifted a quarter period. */
export function cosinePath(o: WaveOptions): string {
  return sinePath({ ...o, phase: (o.phase ?? 0) + Math.PI / 2 });
}

/** The x positions of the vertical asymptotes of tan inside [x0, x1]. */
export function tangentAsymptotes(o: WaveOptions): number[] {
  // tan(k(x - x0) + p) is undefined where k(x - x0) + p = pi/2 + m*pi.
  // We treat one tan "period" as half a wavelength so tan lines up with sin.
  const k = (2 * Math.PI) / o.wavelength;
  const p = o.phase ?? 0;
  const out: number[] = [];
  const mStart = Math.floor((p - Math.PI / 2) / Math.PI) - 1;
  for (let m = mStart; ; m++) {
    const x = o.x0 + (Math.PI / 2 + m * Math.PI - p) / k;
    if (x > o.x1) break;
    if (x >= o.x0) out.push(x);
  }
  return out;
}

/**
 * y = y0 - A tan(kx + phase), each branch cut where it leaves the frame
 * (|y - y0| > clip). Returns one path with a separate M per branch.
 */
export function tangentPath(o: TangentOptions): string {
  const k = (2 * Math.PI) / o.wavelength;
  const p = o.phase ?? 0;
  const A = o.amplitude;
  // inner angle where |A tan u| = clip
  const uMax = Math.atan(o.clip / A);
  const parts: string[] = [];
  // first branch whose centre could reach x0
  const mStart = Math.floor((p - Math.PI) / Math.PI);
  for (let m = mStart; m < mStart + 1000; m++) {
    // branch centre: k(x - x0) + p = m*pi
    const xc = o.x0 + (m * Math.PI - p) / k;
    const xa = Math.max(o.x0, xc - uMax / k);
    const xb = Math.min(o.x1, xc + uMax / k);
    if (xc - uMax / k > o.x1) break;
    if (xb <= xa) continue;
    // sample in angle space so the steep ends get as many spans as the middle
    const ua = k * (xa - xc);
    const ub = k * (xb - xc);
    const spans = Math.max(4, Math.round(((ub - ua) / (2 * uMax)) * 24));
    let d = "";
    const hu = (ub - ua) / spans;
    for (let i = 0; i <= spans; i++) {
      const u = ua + i * hu;
      const x = xc + u / k;
      const y = o.y - A * Math.tan(u);
      if (i === 0) {
        d += `M${n(x)} ${n(y)}`;
        continue;
      }
      const u0 = u - hu;
      const x0 = xc + u0 / k;
      const y0 = o.y - A * Math.tan(u0);
      // derivative w.r.t. u: dx/du = 1/k, dy/du = -A sec^2 u
      const s0 = 1 / Math.cos(u0) ** 2;
      const s1 = 1 / Math.cos(u) ** 2;
      d += `C${n(x0 + hu / k / 3)} ${n(y0 - (A * s0 * hu) / 3)} ${n(x - hu / k / 3)} ${n(
        y + (A * s1 * hu) / 3,
      )} ${n(x)} ${n(y)}`;
    }
    parts.push(d);
  }
  return parts.join("");
}

/**
 * Parallel sine lines: `count` copies of the same wave, stacked `gap` px
 * apart. Like contour lines on a tide chart. Returns one d per line,
 * top to bottom. `phaseStep` drifts each line's phase for a rolling look.
 */
export function parallelWaves(
  o: WaveOptions & { count: number; gap: number; phaseStep?: number },
): string[] {
  const out: string[] = [];
  const top = o.y - ((o.count - 1) * o.gap) / 2;
  for (let i = 0; i < o.count; i++) {
    out.push(
      sinePath({
        ...o,
        y: top + i * o.gap,
        phase: (o.phase ?? 0) + i * (o.phaseStep ?? 0),
      }),
    );
  }
  return out;
}

export type RingOptions = {
  cx: number;
  cy: number;
  /** mean radius */
  r: number;
  /** radial amplitude of the wave, px */
  amplitude: number;
  /** whole number of crests around the ring (must be an integer to close) */
  cycles: number;
  phase?: number;
  /** spans per crest, default 8 */
  spansPerCycle?: number;
};

/**
 * A sine wave wrapped round a circle so it never ends:
 * r(t) = r + A sin(cycles * t + phase). The closed "perpetual wave".
 * Built with Hermite Beziers in polar form, closed with Z.
 */
export function waveRingPath(o: RingOptions): string {
  const N = Math.round(o.cycles);
  const spans = N * (o.spansPerCycle ?? 8);
  const p = o.phase ?? 0;
  const pt = (t: number) => {
    const rr = o.r + o.amplitude * Math.sin(N * t + p);
    return { x: o.cx + rr * Math.cos(t), y: o.cy - rr * Math.sin(t) };
  };
  const dt = (t: number) => {
    const rr = o.r + o.amplitude * Math.sin(N * t + p);
    const dr = o.amplitude * N * Math.cos(N * t + p);
    return {
      x: dr * Math.cos(t) - rr * Math.sin(t),
      y: -(dr * Math.sin(t) + rr * Math.cos(t)),
    };
  };
  const h = (2 * Math.PI) / spans;
  const s = pt(0);
  let d = `M${n(s.x)} ${n(s.y)}`;
  for (let i = 0; i < spans; i++) {
    const a = i * h;
    const b = a + h;
    const A = pt(a);
    const B = pt(b);
    const dA = dt(a);
    const dB = dt(b);
    d += `C${n(A.x + (dA.x * h) / 3)} ${n(A.y + (dA.y * h) / 3)} ${n(B.x - (dB.x * h) / 3)} ${n(
      B.y - (dB.y * h) / 3,
    )} ${n(B.x)} ${n(B.y)}`;
  }
  return d + "Z";
}

/**
 * Concentric wave rings, `count` rings `gap` px apart, inner first.
 * `decay` (optional): amplitude of ring i is amplitude * exp(-i / decay),
 * so the wave settles into plain circles outwards, like a ripple going
 * still, or funding pulling price back to centre. Omit for equal rings.
 */
export function concentricWaveRings(
  o: RingOptions & { count: number; gap: number; phaseStep?: number; decay?: number },
): string[] {
  const out: string[] = [];
  for (let i = 0; i < o.count; i++) {
    out.push(
      waveRingPath({
        ...o,
        r: o.r + i * o.gap,
        amplitude: o.decay ? o.amplitude * Math.exp(-i / o.decay) : o.amplitude,
        phase: (o.phase ?? 0) + i * (o.phaseStep ?? 0),
      }),
    );
  }
  return out;
}

/** A plain circle as path data (two arcs), handy for clip paths and masks. */
export function circlePath(cx: number, cy: number, r: number): string {
  return `M${n(cx - r)} ${n(cy)}A${n(r)} ${n(r)} 0 1 0 ${n(cx + r)} ${n(cy)}A${n(r)} ${n(r)} 0 1 0 ${n(cx - r)} ${n(cy)}Z`;
}

/**
 * The unit circle with a travelling point. At angle t the point sits at
 * (cos t, sin t); its height is the sine. Use `unitCircle(...).point` to
 * place the dot and draw a dashed or hairline drop to the wave.
 */
export function unitCircle(cx: number, cy: number, r: number, t: number) {
  const point: Point = { x: cx + r * Math.cos(t), y: cy - r * Math.sin(t) };
  return {
    circle: circlePath(cx, cy, r),
    point,
    /** the radius from centre to the point */
    radius: `M${n(cx)} ${n(cy)}L${n(point.x)} ${n(point.y)}`,
    /** the horizontal axis through the centre */
    axis: `M${n(cx - r)} ${n(cy)}L${n(cx + r)} ${n(cy)}`,
  };
}

/** Value of the brand wave at x, for placing a dot exactly on a curve. */
export function sineAt(o: WaveOptions, x: number): Point {
  const k = (2 * Math.PI) / o.wavelength;
  return { x, y: o.y - o.amplitude * Math.sin(k * (x - o.x0) + (o.phase ?? 0)) };
}

/**
 * A price series drawn as a smooth line (Catmull-Rom to Bezier).
 * For live prices in the app and trailer: the price is a line, a wave.
 * `values` are mapped into the box [x0, x1] x [top, bottom].
 */
export function seriesPath(
  values: number[],
  box: { x0: number; x1: number; top: number; bottom: number },
  range?: { min: number; max: number },
): string {
  if (values.length < 2) return "";
  const min = range?.min ?? Math.min(...values);
  const max = range?.max ?? Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => ({
    x: box.x0 + ((box.x1 - box.x0) * i) / (values.length - 1),
    y: box.bottom - ((v - min) / span) * (box.bottom - box.top),
  }));
  let d = `M${n(pts[0].x)} ${n(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    d += `C${n(p1.x + (p2.x - p0.x) / 6)} ${n(p1.y + (p2.y - p0.y) / 6)} ${n(p2.x - (p3.x - p1.x) / 6)} ${n(
      p2.y - (p3.y - p1.y) / 6,
    )} ${n(p2.x)} ${n(p2.y)}`;
  }
  return d;
}

/**
 * THE MARK. A disc cut in two by one true period of y = sin x.
 *
 * Construction (R = disc radius):
 *  - the disc has diameter 2R and stands for one full period, 0 to 2 pi,
 *    so 1 unit of the sine's x axis = R / pi.
 *  - the wave is drawn at true scale: amplitude 1 unit = R / pi (about 0.318 R).
 *    Nothing is stretched, it is the honest graph of sin x.
 *  - the wave starts and ends on the horizontal diameter, rising first.
 *  - the cut (gap) is R / 7 wide, measured along the curve's normal,
 *    so it has an even width all the way across.
 *  - above the cut: the crest piece. Below: the trough piece. The two are
 *    identical, rotated 180 degrees about the centre.
 *
 * `phase` lets the trailer roll the wave through the disc (0 = the logo).
 * Returns two closed paths in a box of `size` x `size`.
 */
export function markPaths(size = 200, phase = 0, gapRatio = 1 / 7) {
  const R = size / 2;
  const cx = R;
  const cy = R;
  const A = R / Math.PI;
  const h = (R * gapRatio) / 2;
  const k = Math.PI / R; // one period across the diameter
  // centre line of the cut, param t is x
  const yAt = (t: number) => cy - A * Math.sin(k * t + phase);
  const slope = (t: number) => -A * k * Math.cos(k * t + phase);
  // offset point, side = +1 (upper, crest piece) or -1 (lower, trough piece)
  const off = (t: number, side: number): Point => {
    const s = slope(t);
    const len = Math.hypot(1, s);
    // up-normal in screen space is (s, -1) / len
    return { x: t + (side * h * s) / len, y: yAt(t) + (side * -h) / len };
  };
  const dist = (p: Point) => Math.hypot(p.x - cx, p.y - cy);
  // find where the offset curve crosses the circle, by bisection
  const cross = (side: number, a: number, b: number) => {
    let lo = a;
    let hi = b;
    const inside = (t: number) => dist(off(t, side)) < R;
    const loIn = inside(lo);
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (inside(mid) === loIn) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const piece = (side: number) => {
    const ta = cross(side, -R * 0.5, R); // left crossing
    const tb = cross(side, R, size + R * 0.5); // right crossing
    const spans = 24;
    const dtt = (tb - ta) / spans;
    const eps = 1e-4;
    const d1 = (t: number) => {
      const p = off(t - eps, side);
      const q = off(t + eps, side);
      return { x: (q.x - p.x) / (2 * eps), y: (q.y - p.y) / (2 * eps) };
    };
    const P0 = off(ta, side);
    let d = `M${n(P0.x)} ${n(P0.y)}`;
    for (let i = 0; i < spans; i++) {
      const a = ta + i * dtt;
      const b = a + dtt;
      const A0 = off(a, side);
      const B0 = off(b, side);
      const da = d1(a);
      const db = d1(b);
      d += `C${n(A0.x + (da.x * dtt) / 3)} ${n(A0.y + (da.y * dtt) / 3)} ${n(B0.x - (db.x * dtt) / 3)} ${n(
        B0.y - (db.y * dtt) / 3,
      )} ${n(B0.x)} ${n(B0.y)}`;
    }
    const P1 = off(tb, side);
    // close along the circle: over the top for the crest piece, under for the trough
    const ang = (p: Point) => Math.atan2(cy - p.y, p.x - cx); // maths angle, y up
    let a1 = ang(P1);
    let a0 = ang(P0);
    let sweepAngle: number;
    if (side > 0) {
      // counter-clockwise (maths) from P1 to P0
      while (a0 < a1) a0 += 2 * Math.PI;
      sweepAngle = a0 - a1;
    } else {
      while (a1 < a0) a1 += 2 * Math.PI;
      sweepAngle = a1 - a0;
    }
    const large = sweepAngle > Math.PI ? 1 : 0;
    const sweep = side > 0 ? 0 : 1; // SVG sweep flag (y down)
    d += `A${n(R)} ${n(R)} 0 ${large} ${sweep} ${n(P0.x)} ${n(P0.y)}Z`;
    return d;
  };
  return { crest: piece(1), trough: piece(-1), size, radius: R, gap: 2 * h };
}

/** Wrap path strings into a standalone SVG document. */
export function svgDoc(
  width: number,
  height: number,
  body: string,
  opts: { background?: string; title?: string } = {},
): string {
  const bg = opts.background ? `<rect width="${width}" height="${height}" fill="${opts.background}"/>` : "";
  const title = opts.title ? `<title>${opts.title}</title>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${title}${bg}${body}</svg>\n`;
}

/** Stroke a set of paths with round ends, the brand default. */
export function strokes(paths: string[] | string, color: string, width: number, extra = ""): string {
  const list = Array.isArray(paths) ? paths : [paths];
  return list
    .map(
      (d) =>
        `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`,
    )
    .join("");
}
