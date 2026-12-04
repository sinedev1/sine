/**
 * The only module that talks to the sine backend.
 *
 * Base URL: EXPO_PUBLIC_API_URL (read at bundle time), default http://localhost:8787.
 * On a phone, localhost is the phone itself: set EXPO_PUBLIC_API_URL to the Mac's
 * LAN address, for example http://192.168.1.20:8787 (see README.md).
 *
 * Seams for later milestones: `setSessionToken` will carry the wallet session
 * (POST /auth/verify) once auth lands; trading, thesis and agent calls go here too.
 */
import type { ApiError, Health, MarketDetail, MarketList } from "./types";

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");

const TIMEOUT_MS = 10_000;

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

let sessionToken: string | null = null;
/** Set by the auth flow (not built yet). */
export function setSessionToken(token: string | null) {
  sessionToken = token;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    throw new ApiRequestError({ kind: "network", message: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiRequestError({ kind: "parse", message: `Unexpected response from ${path} (${res.status})` });
  }
  if (!res.ok) {
    const err = (body as ApiError)?.error;
    throw new ApiRequestError({
      kind: "http",
      status: res.status,
      code: err?.code ?? "http_error",
      message: err?.message ?? `HTTP ${res.status}`,
    });
  }
  return body as T;
}

export const api = {
  health: () => request<Health>("/health"),
  markets: () => request<MarketList>("/markets"),
  market: (symbol: string) => request<MarketDetail>(`/markets/${encodeURIComponent(symbol)}`),
};
