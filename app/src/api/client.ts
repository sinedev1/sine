/**
 * The only module that talks to the sine backend.
 *
 * Base URL: EXPO_PUBLIC_API_URL (read at bundle time), default http://localhost:8787.
 * On a phone, localhost is the phone itself: set EXPO_PUBLIC_API_URL to the Mac's
 * LAN address, for example http://192.168.1.20:8787 (see README.md).
 *
 * Every endpoint in backend/openapi.json has a method here; `npm run check:api`
 * fails when one is missing. Types come from the generated `schema.d.ts`.
 * The session token is set by the session provider (src/session) after
 * POST /auth/verify and kept in secure storage there, not here.
 */
import type { paths } from "./schema";
import type { ApiError, OrderRequest, SettingsUpdate, ThesisInput } from "./types";

/** The 200 body of an endpoint, straight from the generated contract. */
type Ok<P extends keyof paths, M extends "get" | "post" | "put"> = paths[P][M] extends {
  responses: { 200: { content: { "application/json": infer R } } };
}
  ? R
  : never;

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");

const TIMEOUT_MS = 15_000;

export type ApiFailure =
  /** could not reach the server at all (offline, wrong address, server down) */
  | { kind: "network"; message: string }
  /** the server answered with an error */
  | { kind: "http"; status: number; code: string; message: string }
  /** the server answered with something that was not the expected JSON */
  | { kind: "parse"; message: string };

export class ApiRequestError extends Error {
  constructor(public failure: ApiFailure) {
    super(failure.message);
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

type Method = "GET" | "POST" | "PUT" | "DELETE";

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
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
    parsed = await res.json();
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
  // system
  health: () => get<Ok<"/health", "get">>("/health"),

  // markets
  markets: () => get<Ok<"/markets", "get">>("/markets"),
  market: (symbol: string) => get<Ok<"/markets/{symbol}", "get">>(`/markets/${seg(symbol)}`),
  history: (symbol: string, window: "15m" | "1h" | "1d") =>
    get<Ok<"/markets/{symbol}/history", "get">>(`/markets/${seg(symbol)}/history?window=${window}`),
  marketStats: (symbol: string) => get<Ok<"/markets/{symbol}/stats", "get">>(`/markets/${seg(symbol)}/stats`),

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

  // portfolio
  positions: (status: "open" | "closed" | "all" = "open") => get<Ok<"/positions", "get">>(`/positions?status=${status}`),
  position: (id: string) => get<Ok<"/positions/{id}", "get">>(`/positions/${seg(id)}`),
  portfolio: () => get<Ok<"/portfolio", "get">>("/portfolio"),

  // thesis
  thesis: (positionId: string) => get<Ok<"/positions/{id}/thesis", "get">>(`/positions/${seg(positionId)}/thesis`),
  saveThesis: (positionId: string, t: ThesisInput) =>
    put<Ok<"/positions/{id}/thesis", "put">>(`/positions/${seg(positionId)}/thesis`, t),
  draftThesis: (positionId: string, text: string) =>
    post<Ok<"/positions/{id}/thesis/draft", "post">>(`/positions/${seg(positionId)}/thesis/draft`, { text }),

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
