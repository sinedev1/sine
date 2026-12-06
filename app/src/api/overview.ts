/**
 * GET /agent/overview: what the agent would say first, computed in code on
 * the backend (no model call). At most three items, most important first, a
 * quiet flag when nothing material changed, and what the agent watches for
 * this trader. Read by `toOverview`, which drops anything malformed, so a
 * half-right answer never breaks a screen. A missing route (an older
 * backend) or any failure means the surfaces render nothing.
 *
 * Not in schema.d.ts yet, and api/client.ts has no method for it, so this
 * file makes the authenticated call itself (`authed`, shared with
 * orderPreview.ts) with the same base URL and the same bearer token. When the
 * lead adds `api.agentOverview` / `api.orderPreview` to client.ts, swap the
 * two fetchers over and delete `authed`.
 *
 * Pure apart from `authed` (which loads storage lazily), so the parser is
 * covered by test/agent-overview.test.mjs.
 */
import { API_URL, ApiRequestError } from "./client";
import type { ApiError } from "./types";

/** "watch": one of the trader's own watches fired */
export type OverviewKind = "position_risk" | "plan" | "exposure" | "funding" | "pattern" | "watch";
export type OverviewTone = "calm" | "notice" | "warn";
export type OverviewAction = { type: "open_market"; symbol: string; label: string } | { type: "ask"; prompt: string; label: string };

export type OverviewItem = {
  id: string;
  kind: OverviewKind;
  tone: OverviewTone;
  title: string;
  body: string;
  action: OverviewAction | null;
};

export type WatchItem = { id: string; title: string; detail: string; market: string | null; position_id: string | null };

export type Overview = {
  as_of: string;
  quiet: boolean;
  headline: string;
  items: OverviewItem[];
  watching: WatchItem[];
};

const KINDS: OverviewKind[] = ["position_risk", "plan", "exposure", "funding", "pattern", "watch"];
const TONES: OverviewTone[] = ["calm", "notice", "warn"];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

function toAction(v: unknown): OverviewAction | null {
  const a = obj(v);
  if (!a) return null;
  const label = str(a.label);
  if (!label) return null;
  if (a.type === "open_market") {
    const symbol = str(a.symbol);
    return symbol ? { type: "open_market", symbol, label } : null;
  }
  if (a.type === "ask") {
    const prompt = str(a.prompt);
    return prompt ? { type: "ask", prompt, label } : null;
  }
  return null;
}

function toItem(v: unknown, i: number): OverviewItem | null {
  const o = obj(v);
  if (!o) return null;
  const title = str(o.title);
  const body = str(o.body);
  if (!title || !body) return null;
  return {
    id: str(o.id) ?? `item-${i}`,
    kind: KINDS.includes(o.kind as OverviewKind) ? (o.kind as OverviewKind) : "position_risk",
    tone: TONES.includes(o.tone as OverviewTone) ? (o.tone as OverviewTone) : "notice",
    title,
    body,
    action: toAction(o.action),
  };
}

function toWatch(v: unknown, i: number): WatchItem | null {
  const o = obj(v);
  if (!o) return null;
  const title = str(o.title);
  if (!title) return null;
  return { id: str(o.id) ?? `watch-${i}`, title, detail: str(o.detail) ?? "", market: str(o.market), position_id: str(o.position_id) };
}

/** The answer, checked: null when it is not an overview at all. Items are capped at three; quiet means no items. */
export function toOverview(raw: unknown): Overview | null {
  const o = obj(raw);
  if (!o) return null;
  const headline = str(o.headline);
  if (!headline) return null;
  const items = (Array.isArray(o.items) ? o.items : [])
    .map(toItem)
    .filter((x): x is OverviewItem => x !== null)
    .slice(0, 3);
  const quiet = o.quiet === true || items.length === 0;
  const watching = (Array.isArray(o.watching) ? o.watching : []).map(toWatch).filter((x): x is WatchItem => x !== null);
  return { as_of: str(o.as_of) ?? "", quiet, headline, items: quiet ? [] : items, watching };
}

/** What the Home card shows: the most important item, the quiet line (only with positions open), or nothing. */
export type Brief = { kind: "quiet" } | { kind: "item"; item: OverviewItem };

export function briefFor(o: Overview | null, hasPositions: boolean): Brief | null {
  if (!o) return null;
  if (o.quiet || o.items.length === 0) return hasPositions ? { kind: "quiet" } : null;
  return { kind: "item", item: o.items[0] };
}

/* ------------------------------------------------------------------ the call */

const STORE = "session";
const TIMEOUT_MS = 15_000;

/**
 * An authenticated JSON call, as api/client.ts makes them: same base URL, the
 * session's bearer token, the same ApiRequestError on failure (so `isMissing`
 * reads a 404 the same way).
 */
export async function authed<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const { getJson } = await import("../lib/storage");
  const session = await getJson<{ token?: string }>(STORE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiRequestError({ kind: "network", message: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await res.text());
  } catch {
    throw new ApiRequestError({ kind: "parse", message: `Unexpected response from ${path} (${res.status})` });
  }
  if (!res.ok) {
    const err = (parsed as ApiError)?.error;
    throw new ApiRequestError({ kind: "http", status: res.status, code: err?.code ?? "http_error", message: err?.message ?? `HTTP ${res.status}` });
  }
  return parsed as T;
}

/** GET /agent/overview, checked. Rejects when the route is missing or the answer is not an overview. */
export const fetchOverview = (): Promise<Overview> =>
  authed<unknown>("GET", "/agent/overview").then((raw) => {
    const o = toOverview(raw);
    if (!o) throw new ApiRequestError({ kind: "parse", message: "Unexpected response from /agent/overview" });
    return o;
  });
