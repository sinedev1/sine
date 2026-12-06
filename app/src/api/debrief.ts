/**
 * The debrief of a trade: GET /positions/:id/debrief. For a closed position
 * it carries the result (net, gross, fees, funding, how sure it is), the plan
 * against what happened, the observable process facts, the reason given at
 * close and the position's story (its events). For an open position the
 * backend may answer with the story so far; when it does not, nothing shows.
 *
 * The backend computes and formats every figure; this file only reads the
 * answer defensively (`toDebrief`), so a missing or mistyped field drops that
 * part instead of breaking the screen. Answers are kept for a few minutes per
 * position, so the closed-trade screen opens at once after the close sheet
 * has already asked. Pure functions here are covered by test/debrief.test.mjs.
 */
import { api } from "./client";

export type ResultQuality = "exact" | "estimate" | "unknown";
export type StoryKind = "opened" | "added" | "reduced" | "alert" | "plan_changed" | "closed";

/** One moment in a position's story. Plain data, so a later replay screen can plot it. */
export type StoryEvent = { at: string; kind: StoryKind; title: string; detail: string | null; price: number | null };

export type ProcessFact = { label: string; kept: boolean | null };

export type Debrief = {
  as_of: string;
  market: string;
  side: "long" | "short";
  leverage: number | null;
  net_usd: number | null;
  gross_usd: number | null;
  fees_usd: number | null;
  funding_usd: number | null;
  result_quality: ResultQuality;
  held: string;
  entry_price: number | null;
  exit_price: number | null;
  plan: { text: string; playbook: string | null } | null;
  what_happened: string | null;
  process: ProcessFact[];
  reason: string | null;
  events: StoryEvent[];
  /** the backend left money out because the trader hides it */
  hidden: boolean;
};

const KINDS: StoryKind[] = ["opened", "added", "reduced", "alert", "plan_changed", "closed"];
const QUALITIES: ResultQuality[] = ["exact", "estimate", "unknown"];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The story's events, oldest first; an event without a readable time or title is left out. */
export function toEvents(raw: unknown): StoryEvent[] {
  const out: StoryEvent[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const o = obj(x);
    const at = str(o?.at);
    const title = str(o?.title);
    if (!o || !at || !title || !Number.isFinite(Date.parse(at))) continue;
    const kind = KINDS.includes(o.kind as StoryKind) ? (o.kind as StoryKind) : "alert";
    out.push({ at, kind, title, detail: str(o.detail), price: num(o.price) });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The answer, read defensively; null when it is not a debrief at all. */
export function toDebrief(raw: unknown): Debrief | null {
  const r = obj(raw);
  const market = str(r?.market);
  if (!r || !market) return null;
  const side = r.side === "short" ? "short" : r.side === "long" ? "long" : null;
  if (!side) return null;
  const p = obj(r.plan);
  const planText = str(p?.text);
  const process: ProcessFact[] = [];
  for (const x of Array.isArray(r.process) ? r.process : []) {
    const o = obj(x);
    const label = str(o?.label);
    if (!o || !label) continue;
    process.push({ label, kept: typeof o.kept === "boolean" ? o.kept : null });
  }
  const net = num(r.net_usd);
  const quality = QUALITIES.includes(r.result_quality as ResultQuality) ? (r.result_quality as ResultQuality) : "unknown";
  return {
    as_of: str(r.as_of) ?? "",
    market,
    side,
    leverage: num(r.leverage),
    net_usd: net,
    gross_usd: num(r.gross_usd),
    fees_usd: num(r.fees_usd),
    funding_usd: num(r.funding_usd),
    // a result with no figure is not known, whatever the label says
    result_quality: net === null ? "unknown" : quality,
    held: str(r.held) ?? "",
    entry_price: num(r.entry_price),
    exit_price: num(r.exit_price),
    plan: planText ? { text: planText, playbook: str(p?.playbook) } : null,
    what_happened: str(r.what_happened),
    process,
    reason: str(r.reason),
    events: toEvents(r.events),
    hidden: r.hidden === true,
  };
}

/** An event's time as the story lists it: "Dec 4, 3:12 PM", with the year when it is not this year's. */
export function eventTimeText(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
}

/**
 * Event kinds whose detail may state a result in money (a reduce or the
 * close): their detail is left out while the trader hides P&L.
 */
export const RESULT_KINDS: StoryKind[] = ["reduced", "closed"];

/* ------------------------------------------------------------------ fetch */

type Calls = { debrief?: (id: string, reveal?: boolean) => Promise<unknown> };
const calls = api as unknown as Calls;

const TTL_MS = 3 * 60_000;
const cache = new Map<string, { at: number; data: Debrief | null }>();
const keyOf = (id: string, reveal: boolean) => `${id}|${reveal ? 1 : 0}`;

/** A debrief already fetched in the last few minutes (undefined: none kept). */
export function cachedDebrief(id: string, reveal = false): Debrief | null | undefined {
  const c = cache.get(keyOf(id, reveal));
  return c && Date.now() - c.at < TTL_MS ? c.data : undefined;
}

/**
 * GET /positions/:id/debrief. Null when the endpoint is not there (404, also as an unreadable body), the
 * position has no debrief, or the answer is not readable; other failures
 * reject, so a screen can offer to try again.
 */
export async function fetchDebrief(id: string, reveal = false): Promise<Debrief | null> {
  if (typeof calls.debrief !== "function") return null;
  let data: Debrief | null;
  try {
    data = toDebrief(await calls.debrief(id, reveal));
  } catch (e) {
    const f = (e as { failure?: { kind?: string; status?: number } }).failure;
    // a route that is not deployed answers a plain-text 404, which reads as a parse failure
    if (f?.kind === "parse" || (f?.kind === "http" && (f.status === 404 || f.status === 405 || f.status === 409 || f.status === 422))) data = null;
    else throw e;
  }
  cache.set(keyOf(id, reveal), { at: Date.now(), data });
  return data;
}
