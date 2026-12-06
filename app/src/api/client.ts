/**
 * The only module that talks to the sine backend.
 *
 * Base URL: EXPO_PUBLIC_API_URL (read at bundle time), default the deployed
 * backend. For local development set EXPO_PUBLIC_API_URL to the Mac's LAN
 * address, for example http://192.168.1.20:8787 (see README.md); on a phone,
 * localhost is the phone itself.
 *
 * Every endpoint in backend/openapi.json has a method here; `npm run check:api`
 * fails when one is missing. Types come from the generated `schema.d.ts`.
 * The session token is set by the session provider (src/session) after
 * POST /auth/verify and kept in secure storage there, not here.
 */
import type { paths } from "./schema";
import type { ApiError, DemoScenarioRequest, OrderRequest, SettingsUpdate, ThesisInput } from "./types";

/** The 200 body of an endpoint, straight from the generated contract. */
type Ok<P extends keyof paths, M extends "get" | "post" | "put" | "delete"> = paths[P][M] extends {
  responses: { 200: { content: { "application/json": infer R } } };
}
  ? R
  : never;

export const DEFAULT_API_URL = "https://backend-production-2f31927d.up.railway.app";
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");

const TIMEOUT_MS = 15_000;
/** The agent can take up to 30 seconds to answer a chat question. */
const CHAT_TIMEOUT_MS = 35_000;

export type ApiFailure =
  /** could not reach the server at all (offline, wrong address, server down) */
  | { kind: "network"; message: string }
  /** the server answered with an error */
  | { kind: "http"; status: number; code: string; message: string }
  /** the server answered with something that was not the expected JSON */
  | { kind: "parse"; message: string };

export class ApiRequestError extends Error {
  failure: ApiFailure;
  constructor(failure: ApiFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

/** The error code of a failed call, or null. */
export const errorCode = (e: unknown): string | null =>
  e instanceof ApiRequestError && e.failure.kind === "http" ? e.failure.code : null;

export const toFailure = (e: unknown): ApiFailure =>
  e instanceof ApiRequestError ? e.failure : { kind: "network", message: e instanceof Error ? e.message : String(e) };

let sessionToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

/** Set by the session provider after sign-in, cleared on sign-out. */
export function setSessionToken(token: string | null) {
  sessionToken = token;
}

/** Called when an authenticated call answers 401 (expired or revoked session). */
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

/** GET /demo/access, until the route is in the generated contract. */
export type DemoAccess = { allowed: boolean };
/** POST /paper/reset answers 200; the body is not relied on. */
export type PaperReset = Record<string, unknown>;

type Method = "GET" | "POST" | "PUT" | "DELETE";

async function request<T>(method: Method, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiRequestError({ kind: "network", message: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
  }
  let parsed: unknown;
  try {
    const raw = await res.text();
    // an empty 2xx body (a route that only says "done") reads as {}
    parsed = raw.trim() === "" && res.ok ? {} : JSON.parse(raw);
  } catch {
    throw new ApiRequestError({ kind: "parse", message: `Unexpected response from ${path} (${res.status})` });
  }
  if (!res.ok) {
    const err = (parsed as ApiError)?.error;
    if (res.status === 401 && sessionToken && !path.startsWith("/auth/")) onUnauthorized?.();
    throw new ApiRequestError({
      kind: "http",
      status: res.status,
      code: err?.code ?? "http_error",
      message: err?.message ?? `HTTP ${res.status}`,
    });
  }
  return parsed as T;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body: unknown = {}) => request<T>("POST", path, body);
const put = <T>(path: string, body: unknown) => request<T>("PUT", path, body);
const seg = encodeURIComponent;

export const api = {
  // agent chat
  chatList: (limit = 50) => get<Ok<"/agent/chat", "get">>(`/agent/chat?limit=${limit}`),
  chatSend: (b: { message: string; market?: string; position_id?: string }) =>
    request<Ok<"/agent/chat", "post">>("POST", "/agent/chat", b, CHAT_TIMEOUT_MS),
  chatClear: () => request<Ok<"/agent/chat", "delete">>("DELETE", "/agent/chat"),
  // system
  health: () => get<Ok<"/health", "get">>("/health"),

  // markets
  markets: () => get<Ok<"/markets", "get">>("/markets"),
  market: (symbol: string) => get<Ok<"/markets/{symbol}", "get">>(`/markets/${seg(symbol)}`),
  history: (symbol: string, window: "15m" | "1h" | "1d") =>
    get<Ok<"/markets/{symbol}/history", "get">>(`/markets/${seg(symbol)}/history?window=${window}`),
  candles: (symbol: string, interval: string, limit = 60) =>
    get<Ok<"/markets/{symbol}/candles", "get">>(`/markets/${seg(symbol)}/candles?interval=${seg(interval)}&limit=${limit}`),
  marketStats: (symbol: string) => get<Ok<"/markets/{symbol}/stats", "get">>(`/markets/${seg(symbol)}/stats`),
  /** Top traders, order flow and the book lean. Not in schema.d.ts yet: read by toPulse (api/pulseContent.ts). */
  pulse: (symbol: string) => get<unknown>(`/markets/${seg(symbol)}/pulse`),
  positionChanges: (id: string) => get<unknown>(`/positions/${seg(id)}/changes`),
  positionSeen: (id: string) => post<unknown>(`/positions/${seg(id)}/seen`),
  /** A trade's debrief and story (not in schema.d.ts yet: read by api/debrief.ts). */
  debrief: (id: string, reveal = false) => get<unknown>(`/positions/${seg(id)}/debrief${reveal ? "?reveal=1" : ""}`),
  // playbooks (not in schema.d.ts yet: read by api/playbooks.ts)
  playbooks: () => get<unknown>("/playbooks"),
  createPlaybook: (b: unknown) => post<unknown>("/playbooks", b),
  updatePlaybook: (id: string, b: unknown) => put<unknown>(`/playbooks/${seg(id)}`, b),
  archivePlaybook: (id: string) => request<unknown>("DELETE", `/playbooks/${seg(id)}`),
  playbookResults: (reveal = false) => get<unknown>(`/playbooks/results${reveal ? "?reveal=1" : ""}`),
  tagPlaybook: (positionId: string, playbookId: string | null) => post<unknown>(`/positions/${seg(positionId)}/playbook`, { playbook_id: playbookId }),
  // history (not in schema.d.ts yet: read by api/fingerprint.ts and api/replay.ts)
  fingerprint: (days = 90, reveal = false) => get<unknown>(`/agent/fingerprint?days=${days}${reveal ? "&reveal=1" : ""}`),
  replay: (id: string, reveal = false) => get<unknown>(`/positions/${seg(id)}/replay${reveal ? "?reveal=1" : ""}`),
  closeReason: (id: string, reason: string | null) => post<unknown>(`/positions/${seg(id)}/close-reason`, { reason }),
  // watches, the daily brief, notable markets (not in schema.d.ts yet: read by api/watches.ts, api/brief.ts, api/notable.ts)
  watches: () => get<unknown>("/watches"),
  watchDraft: (text: string) => post<unknown>("/watches/draft", { text }),
  createWatch: (b: { text: string; rule: unknown; summary: string }) => post<unknown>("/watches", b),
  updateWatch: (id: string, b: { paused: boolean }) => put<unknown>(`/watches/${seg(id)}`, b),
  deleteWatch: (id: string) => request<unknown>("DELETE", `/watches/${seg(id)}`),
  agentBrief: (tzOffsetMin: number) => get<unknown>(`/agent/brief?tz_offset_min=${Math.round(tzOffsetMin)}`),
  agentBriefSeen: () => post<unknown>("/agent/brief/seen"),
  notable: () => get<unknown>("/markets/notable"),
  // what sine remembers (not in schema.d.ts yet: read by api/memory.ts)
  memory: () => get<unknown>("/agent/memory"),
  addMemory: (text: string) => post<unknown>("/agent/memory", { text }),
  updateMemory: (id: string, text: string) => put<unknown>(`/agent/memory/${seg(id)}`, { text }),
  deleteMemory: (id: string) => request<unknown>("DELETE", `/agent/memory/${seg(id)}`),

  // auth
  nonce: (wallet: string) => post<Ok<"/auth/nonce", "post">>("/auth/nonce", { wallet }),
  verify: (b: { wallet: string; nonce: string; signature: string; signature_encoding?: "base58" | "base64" }) =>
    post<Ok<"/auth/verify", "post">>("/auth/verify", b),
  me: () => get<Ok<"/auth/me", "get">>("/auth/me"),
  logout: () => post<Ok<"/auth/logout", "post">>("/auth/logout"),

  // trading
  quote: (o: OrderRequest) => post<Ok<"/orders/quote", "post">>("/orders/quote", o),
  buildOrder: (o: OrderRequest) => post<Ok<"/orders/build", "post">>("/orders/build", o),
  buildClose: (positionId: string, pct = 100) =>
    post<Ok<"/positions/{id}/close/build", "post">>(`/positions/${seg(positionId)}/close/build`, { pct }),
  confirm: (reference: string, signature?: string) =>
    post<Ok<"/tx/confirm", "post">>("/tx/confirm", signature ? { reference, signature } : { reference }),

  // portfolio. With hide numbers on, money fields come back null with hidden: true;
  // reveal asks for them for this one call (the setting stays as it is).
  positions: (status: "open" | "closed" | "all" = "open", reveal = false) =>
    get<Ok<"/positions", "get">>(`/positions?status=${status}${reveal ? "&reveal=1" : ""}`),
  position: (id: string, reveal = false) => get<Ok<"/positions/{id}", "get">>(`/positions/${seg(id)}${reveal ? "?reveal=1" : ""}`),
  /** includes the reframed view (portfolio, positions over their horizon, risk that is never hidden) */
  portfolio: (reveal = false) => get<Ok<"/portfolio", "get">>(`/portfolio${reveal ? "?reveal=1" : ""}`),

  // thesis
  thesis: (positionId: string) => get<Ok<"/positions/{id}/thesis", "get">>(`/positions/${seg(positionId)}/thesis`),
  saveThesis: (positionId: string, t: ThesisInput) =>
    put<Ok<"/positions/{id}/thesis", "put">>(`/positions/${seg(positionId)}/thesis`, t),
  draftThesis: (positionId: string, text: string) =>
    post<Ok<"/positions/{id}/thesis/draft", "post">>(`/positions/${seg(positionId)}/thesis/draft`, { text }),

  // agent
  agentFeed: (o: { limit?: number; includeDismissed?: boolean; positionId?: string } = {}) =>
    get<Ok<"/agent/feed", "get">>(
      `/agent/feed?limit=${o.limit ?? 50}&include_dismissed=${o.includeDismissed ? "true" : "false"}${o.positionId ? `&position_id=${seg(o.positionId)}` : ""}`,
    ),
  dismissMessage: (id: string) => post<Ok<"/agent/messages/{id}/dismiss", "post">>(`/agent/messages/${seg(id)}/dismiss`),
  /** Requested in parallel with the close build; never awaited by the close. */
  closeCheckin: (positionId: string, reveal = false) =>
    get<Ok<"/positions/{id}/close/checkin", "get">>(`/positions/${seg(positionId)}/close/checkin${reveal ? "?reveal=1" : ""}`),

  // recaps
  digests: (limit = 20, reveal = false) => get<Ok<"/digests", "get">>(`/digests?limit=${limit}${reveal ? "&reveal=1" : ""}`),
  latestDigest: (reveal = false) => get<Ok<"/digests/latest", "get">>(`/digests/latest${reveal ? "?reveal=1" : ""}`),
  /** Make a recap for the current period now (the user asked for it). */
  createDigest: () => post<Ok<"/digests", "post">>("/digests"),

  // dev only: replay a recorded market scenario against the paper adapter
  demoScenario: (r: DemoScenarioRequest) => post<Ok<"/demo/scenario", "post">>("/demo/scenario", r),
  /** Whether this account may use the demo controls. Not in schema.d.ts yet: a 404 or any error means no. */
  demoAccess: () => get<DemoAccess>("/demo/access"),

  // practice account: start over with the starting balance (not in schema.d.ts yet; no body, 200 on success)
  paperReset: () => request<PaperReset>("POST", "/paper/reset"),

  // settings and triggers
  settings: () => get<Ok<"/settings", "get">>("/settings"),
  updateSettings: (u: SettingsUpdate) => put<Ok<"/settings", "put">>("/settings", u),
  triggers: (limit = 50) => get<Ok<"/triggers", "get">>(`/triggers?limit=${limit}`),

  // venue (Phoenix)
  venueAccount: () => get<Ok<"/venue/account", "get">>("/venue/account"),
  buildRegister: () => post<Ok<"/venue/register/build", "post">>("/venue/register/build"),
  buildDeposit: (amountUsd: number) =>
    post<Ok<"/venue/deposit/build", "post">>("/venue/deposit/build", { amount_usd: amountUsd }),
  venueTx: (signature: string) => get<Ok<"/venue/tx/{signature}", "get">>(`/venue/tx/${seg(signature)}`),
};
