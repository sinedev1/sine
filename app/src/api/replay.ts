/**
 * A trade's replay: GET /positions/:id/replay. The price over the life of the
 * position (candles from a little before the open to a little after the
 * close), the moments that mattered (opened, added, reduced, closed) as
 * markers, the levels the trader had (entry, the plan's line, liquidation)
 * and a few facts the backend read off that stretch (best and worst point,
 * funding paid, what the plan's conditions read at the close).
 *
 * Also the one-tap reason for closing: POST /positions/:id/close-reason.
 *
 * The backend computes and formats every figure; this file reads the answer
 * defensively (`toReplay`) and turns it into chart geometry (`replayScale`,
 * `markerLabels`), with no arithmetic on money. A missing route or an
 * unreadable answer is null, and the screen then shows nothing.
 * Pure functions are covered by test/history.test.mjs.
 */
import { useEffect, useState } from "react";
import { api } from "./client";
import { INTERVAL_MS, type IntervalId } from "../lib/chartView";

export type ReplayCandle = { t: number; o: number; h: number; l: number; c: number };
export type ReplayMarkerKind = "opened" | "added" | "reduced" | "alert" | "plan_changed" | "closed";
export type ReplayMarker = { at: number; price: number | null; kind: ReplayMarkerKind; title: string };
export type ReplayLine = { label: string; price: number };
export type ReplayFact = { label: string; value: string; pnl: boolean };

export type Replay = {
  as_of: string;
  market: string;
  side: "long" | "short";
  /** one candle's length in ms */
  iv: number;
  candles: ReplayCandle[];
  markers: ReplayMarker[];
  lines: ReplayLine[];
  facts: ReplayFact[];
};

const KINDS: ReplayMarkerKind[] = ["opened", "added", "reduced", "alert", "plan_changed", "closed"];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const time = (v: unknown): number | null => {
  const s = str(v);
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** The interval's length: the named one when known, else the most common gap between candles. */
function intervalMs(name: string | null, ts: number[]): number {
  if (name && name in INTERVAL_MS) return INTERVAL_MS[name as IntervalId];
  const gaps = ts.slice(1).map((t, i) => t - ts[i]).filter((g) => g > 0).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : 60_000;
}

/** The answer, read defensively; null when there is no price path to draw (fewer than two candles). */
export function toReplay(raw: unknown): Replay | null {
  const r = obj(raw);
  const market = str(r?.market);
  if (!r || !market) return null;
  const candles: ReplayCandle[] = [];
  for (const x of Array.isArray(r.candles) ? r.candles : []) {
    const o = obj(x);
    const t = time(o?.t);
    const [op, h, l, c] = [num(o?.o), num(o?.h), num(o?.l), num(o?.c)];
    if (t === null || op === null || h === null || l === null || c === null || h < l) continue;
    candles.push({ t, o: op, h, l, c });
  }
  candles.sort((a, b) => a.t - b.t);
  if (candles.length < 2) return null;
  const markers: ReplayMarker[] = [];
  for (const x of Array.isArray(r.markers) ? r.markers : []) {
    const o = obj(x);
    const at = time(o?.at);
    const title = str(o?.title);
    if (at === null || !title) continue;
    const kind = KINDS.includes(o?.kind as ReplayMarkerKind) ? (o!.kind as ReplayMarkerKind) : "alert";
    markers.push({ at, price: num(o?.price), kind, title });
  }
  markers.sort((a, b) => a.at - b.at);
  const lines: ReplayLine[] = [];
  for (const x of Array.isArray(r.lines) ? r.lines : []) {
    const o = obj(x);
    const label = str(o?.label);
    const price = num(o?.price);
    if (label && price !== null && price > 0) lines.push({ label, price });
  }
  const facts: ReplayFact[] = [];
  for (const x of Array.isArray(r.facts) ? r.facts : []) {
    const o = obj(x);
    const label = str(o?.label);
    const value = str(o?.value);
    if (label && value) facts.push({ label, value, pnl: o?.pnl === true });
  }
  return {
    as_of: str(r.as_of) ?? "",
    market,
    side: r.side === "short" ? "short" : "long",
    iv: intervalMs(str(r.interval), candles.map((c) => c.t)),
    candles,
    markers,
    lines,
    facts,
  };
}

/* ------------------------------------------------------------------ geometry */

export type ReplayScale = {
  /** the time at the left and right edge (ms) */
  left: number;
  right: number;
  /** the price at the bottom and top of the plot */
  lo: number;
  hi: number;
  x: (t: number) => number;
  y: (p: number) => number;
  /** whether a price is inside the plot's range */
  inside: (p: number) => boolean;
};

/**
 * The plot's scales. The price range fits the candles and the markers'
 * prices, and takes in a level only when it is near (within half the candles'
 * range): a far liquidation would flatten the path, so it stays off the plot
 * and its tag is pinned to the edge instead.
 */
export function replayScale(r: Pick<Replay, "candles" | "markers" | "lines" | "iv">, plotW: number, plotH: number, pad = 0.08): ReplayScale {
  const left = r.candles[0].t;
  const right = r.candles[r.candles.length - 1].t + r.iv;
  let lo = Math.min(...r.candles.map((c) => c.l));
  let hi = Math.max(...r.candles.map((c) => c.h));
  for (const m of r.markers) {
    if (m.price !== null && m.price > 0) {
      lo = Math.min(lo, m.price);
      hi = Math.max(hi, m.price);
    }
  }
  const span0 = hi - lo || Math.abs(hi) * 0.002 || 1;
  for (const l of r.lines) {
    if (l.price >= lo - span0 / 2 && l.price <= hi + span0 / 2) {
      lo = Math.min(lo, l.price);
      hi = Math.max(hi, l.price);
    }
  }
  const span = hi - lo || Math.abs(hi) * 0.002 || 1;
  const bottom = lo - span * pad;
  const top = hi + span * pad;
  return {
    left,
    right,
    lo: bottom,
    hi: top,
    x: (t) => ((t - left) / (right - left)) * plotW,
    y: (p) => plotH - ((p - bottom) / (top - bottom)) * plotH,
    inside: (p) => p >= bottom && p <= top,
  };
}

/** The closing prices as one SVG path, each at the middle of its candle. */
export function closePath(r: Pick<Replay, "candles" | "iv">, s: Pick<ReplayScale, "x" | "y">): string {
  return r.candles.map((c, i) => `${i ? "L" : "M"}${s.x(c.t + r.iv / 2).toFixed(1)} ${s.y(c.c).toFixed(1)}`).join("");
}

/**
 * The candles as four SVG paths (bodies and wicks, up and down), drawn the
 * way the market chart draws them: a body 62% of its slot, a thin wick, and
 * a filled bar instead of a wick when the slot is under 3 points wide.
 */
export function candlePaths(r: Pick<Replay, "candles" | "iv">, s: Pick<ReplayScale, "x" | "y">): { upBody: string; downBody: string; upWick: string; downWick: string } {
  const out = { upBody: "", downBody: "", upWick: "", downWick: "" };
  if (r.candles.length === 0) return out;
  const slot = Math.abs(s.x(r.candles[0].t + r.iv) - s.x(r.candles[0].t));
  const bw = Math.max(1, slot * 0.62);
  const thin = slot < 3;
  const f = (n: number) => n.toFixed(1);
  for (const c of r.candles) {
    const cx = s.x(c.t + r.iv / 2);
    const yo = s.y(c.o);
    const yc = s.y(c.c);
    const top = Math.min(yo, yc);
    const bh = Math.max(1, Math.abs(yo - yc));
    const up = c.c >= c.o;
    const body = thin
      ? `M${f(cx - bw / 2)} ${f(s.y(c.h))}h${f(bw)}V${f(s.y(c.l))}h${f(-bw)}Z`
      : `M${f(cx - bw / 2)} ${f(top)}h${f(bw)}v${f(bh)}h${f(-bw)}Z`;
    const wick = thin ? "" : `M${f(cx)} ${f(s.y(c.h))}V${f(s.y(c.l))}`;
    if (up) {
      out.upBody += body;
      out.upWick += wick;
    } else {
      out.downBody += body;
      out.downWick += wick;
    }
  }
  return out;
}

/** The short word a marker carries on the chart: Entry, Added, Reduced, Exit; other kinds keep their title. */
export function markerWord(m: Pick<ReplayMarker, "kind" | "title">, words: { opened: string; added: string; reduced: string; closed: string }): string {
  if (m.kind === "opened" || m.kind === "added" || m.kind === "reduced" || m.kind === "closed") return words[m.kind];
  return m.title;
}

/**
 * Which marker labels fit along the top: each label is centred on its x and
 * kept inside [0, plotW]; a label that would overlap the one before it is
 * left out (its line and dot stay). Entry and Exit win over what lies
 * between. Returns the left edge of each shown label, or null.
 */
export function markerLabels(items: { x: number; w: number; ends: boolean }[], plotW: number, gap = 6): (number | null)[] {
  const out: (number | null)[] = items.map(() => null);
  const placed: [number, number][] = [];
  const order = items.map((_, i) => i).sort((a, b) => Number(items[b].ends) - Number(items[a].ends) || a - b);
  for (const i of order) {
    const { x, w } = items[i];
    if (!Number.isFinite(x) || w > plotW) continue;
    const x0 = Math.min(plotW - w, Math.max(0, x - w / 2));
    if (placed.some(([a, b]) => x0 < b + gap && x0 + w > a - gap)) continue;
    placed.push([x0, x0 + w]);
    out[i] = x0;
  }
  return out;
}

/* ------------------------------------------------------------------ fetch */

type Calls = { replay?: (id: string, reveal?: boolean) => Promise<unknown>; closeReason?: (id: string, reason: string | null) => Promise<unknown> };
const calls = api as unknown as Calls;

/** GET /positions/:id/replay; null on any failure or an answer with nothing to draw. */
export async function fetchReplay(id: string, reveal = false): Promise<Replay | null> {
  if (typeof calls.replay !== "function") return null;
  try {
    return toReplay(await calls.replay(id, reveal));
  } catch {
    return null;
  }
}

/** The replay of one position; undefined while it is on its way, null when there is none. */
export function useReplay(id: string | null, reveal: boolean): Replay | null | undefined {
  const [st, setSt] = useState<{ k: string; data: Replay | null } | null>(null);
  const k = id ? `${id}|${reveal}` : null;
  useEffect(() => {
    if (!id || !k) return;
    let alive = true;
    fetchReplay(id, reveal).then((data) => alive && setSt({ k, data }));
    return () => {
      alive = false;
    };
  }, [id, reveal, k]);
  if (!k) return null;
  return st && st.k === k ? st.data : undefined;
}

/* ------------------------------------------------------------------ the reason for closing */

/** The one-tap reasons (string keys); the words the trader reads are what is stored. */
export const CLOSE_REASONS = ["reason.newInfo", "reason.risk", "reason.changedMind", "reason.planReached", "reason.other"] as const;

/** Reasons given in this session, so the debrief shows them at once when it comes from its short cache. */
const given = new Map<string, string>();

export const givenReason = (id: string): string | null => given.get(id) ?? null;

/** POST /positions/:id/close-reason { reason }. Throws the API's error. */
export async function saveCloseReason(id: string, reason: string): Promise<void> {
  if (typeof calls.closeReason !== "function") throw new Error("close-reason unavailable");
  await calls.closeReason(id, reason);
  given.set(id, reason);
}
