/**
 * History read back to the trader, as counted facts:
 *
 * - "How you trade": GET /agent/fingerprint?days=90. The period and how many
 *   closed trades it covers, a few figures (average hold, median leverage,
 *   the market traded most, the share with a plan, average win and loss,
 *   fees, funding) and at most four observable patterns, each with its sample.
 *   Under the minimum sample (`enough` false) the backend gives no figures.
 * - The weekly reflection on the recap (`reflection` on GET /digests/latest):
 *   trades and plans in the period, net result, trading costs, the cumulative
 *   result by day and up to three template sentences.
 *
 * The backend computes and formats every figure; this file only reads the
 * answers defensively (a bad row is dropped, never the screen). A missing
 * route reads as null and the screen says nothing. Pure parts are covered by
 * test/history.test.mjs.
 */
import { useEffect, useState } from "react";
import { api } from "./client";

export type FingerprintStat = { key: string; label: string; value: string; pnl: boolean };
export type Pattern = { id: string; text: string; sample: string };

export type Fingerprint = {
  as_of: string;
  period_days: number;
  trades: number;
  enough: boolean;
  stats: FingerprintStat[];
  patterns: Pattern[];
  hidden: boolean;
};

export type Reflection = {
  trades: number;
  plans: number;
  net_usd: number | null;
  costs_usd: number | null;
  curve: { day: string; cumulative_usd: number }[];
  consistent: string | null;
  review: string | null;
  question: string | null;
};

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const count = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 0 ? Math.round(n) : null;
};

/** GET /agent/fingerprint, checked; null when it is not one. */
export function toFingerprint(raw: unknown): Fingerprint | null {
  const r = obj(raw);
  const trades = count(r?.trades);
  const days = count(r?.period_days);
  if (!r || trades === null || !days) return null;
  const stats: FingerprintStat[] = [];
  for (const x of Array.isArray(r.stats) ? r.stats : []) {
    const o = obj(x);
    const label = str(o?.label);
    const value = str(o?.value);
    if (label && value) stats.push({ key: str(o?.key) ?? label, label, value, pnl: o?.pnl === true });
  }
  const patterns: Pattern[] = [];
  for (const x of Array.isArray(r.patterns) ? r.patterns : []) {
    const o = obj(x);
    const text = str(o?.text);
    const sample = str(o?.sample);
    // a pattern without its sample is not shown: every history figure carries one
    if (text && sample) patterns.push({ id: str(o?.id) ?? text, text, sample });
  }
  const enough = r.enough === true;
  return {
    as_of: str(r.as_of) ?? "",
    period_days: days,
    trades,
    enough,
    // under the minimum sample nothing is shown but the count, whatever came
    stats: enough ? stats : [],
    patterns: enough ? patterns.slice(0, 4) : [],
    hidden: r.hidden === true,
  };
}

/**
 * The reflection of a recap answer, wherever the backend put it (on the
 * answer, on the digest or in its data); null when there is none or it says nothing.
 */
export function toReflection(raw: unknown): Reflection | null {
  const r = obj(raw);
  const digest = obj(r?.digest);
  const o = obj(r?.reflection) ?? obj(digest?.reflection) ?? obj(obj(digest?.data)?.reflection);
  const trades = count(o?.trades);
  if (!o || trades === null) return null;
  const curve: Reflection["curve"] = [];
  for (const x of Array.isArray(o.curve) ? o.curve : []) {
    const p = obj(x);
    const day = str(p?.day);
    const v = num(p?.cumulative_usd);
    if (day && v !== null) curve.push({ day, cumulative_usd: v });
  }
  return {
    trades,
    plans: count(o.plans) ?? 0,
    net_usd: num(o.net_usd),
    costs_usd: num(o.costs_usd),
    curve,
    consistent: str(o.consistent),
    review: str(o.review),
    question: str(o.question),
  };
}

/** A small line through the values, scaled into w × h with `pad` points above and below; the range always takes in zero, and zeroY is where it sits. */
export function curveGeometry(values: number[], w: number, h: number, pad = 4): { path: string; zeroY: number; last: { x: number; y: number } } | null {
  if (values.length < 2 || !(w > 0) || !(h > 2 * pad)) return null;
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (values.length - 1)) * w;
  const y = (v: number) => pad + (1 - (v - lo) / span) * (h - 2 * pad);
  const path = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  return { path, zeroY: y(0), last: { x: x(values.length - 1), y: y(values[values.length - 1]) } };
}

/* ------------------------------------------------------------------ fetch */

type Calls = { fingerprint?: (days?: number, reveal?: boolean) => Promise<unknown> };
const calls = api as unknown as Calls;

export type FingerprintState = { phase: "loading" | "ready" | "missing"; data: Fingerprint | null };

/** GET /agent/fingerprint for the account; `missing` when the route fails or answers with something unreadable. */
export function useFingerprint(key: string | null, reveal: boolean, days = 90): FingerprintState {
  const [st, setSt] = useState<{ k: string; data: Fingerprint | null } | null>(null);
  const k = key ? `${key}|${reveal}|${days}` : null;
  useEffect(() => {
    if (!k) return;
    let alive = true;
    const load = typeof calls.fingerprint === "function" ? calls.fingerprint(days, reveal) : Promise.reject(new Error("unavailable"));
    load
      .then((raw) => alive && setSt({ k, data: toFingerprint(raw) }))
      .catch(() => alive && setSt({ k, data: null }));
    return () => {
      alive = false;
    };
    // k holds key, reveal and days
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k]);
  if (!k) return { phase: "missing", data: null };
  // keep the last answer while a reveal reloads, so the figures do not blink
  if (!st || !st.k.startsWith(`${key}|`)) return { phase: "loading", data: null };
  return { phase: st.data ? "ready" : "missing", data: st.data };
}
