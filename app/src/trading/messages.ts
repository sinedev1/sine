/** Plain sentences for what can go wrong with an order or a close. */
import { ApiRequestError } from "../api/client";
import { t, type StringKey } from "../strings";
import { WalletCancelled } from "../wallet/types";
import { TradeError } from "./execute";

const BY_CODE: Record<string, StringKey> = {
  not_registered: "trade.err.notRegistered",
  above_size_cap: "trade.err.aboveSizeCap",
  below_min_size: "trade.err.belowMinSize",
  insufficient_balance: "trade.err.insufficient",
  collateral_too_small: "trade.err.belowMinSize",
  invalid_collateral: "err.sizeZero",
  leverage_out_of_range: "trade.err.leverage",
  slippage_exceeded: "trade.err.slippage",
  position_already_open: "trade.err.alreadyOpen",
  position_not_open: "trade.err.notOpen",
  expired: "trade.err.expired",
  venue_inactive: "trade.err.venueInactive",
  market_inactive: "trade.err.venueInactive",
  account_not_ready: "trade.err.accountNotReady",
  not_enabled: "trade.err.notEnabled",
  venue_unavailable: "trade.err.venueUnavailable",
  chain_unavailable: "trade.err.venueUnavailable",
  upstream_unavailable: "trade.err.venueUnavailable",
  needs_phantom: "trade.err.needsPhantom",
  wrong_wallet: "trade.err.wrongWallet",
  still_pending: "trade.err.stillPending",
  failed_on_chain: "trade.err.failedOnChain",
  unknown_market: "app.errorUnknownMarket",
  unauthorized: "trade.err.signedOut",
};

/** The cap figure from the backend's message, "capped at 50 notional", if present. */
const capOf = (message: string) => /capped at \$?([\d.]+)/.exec(message)?.[1];

export function tradeMessage(e: unknown): string {
  if (e instanceof WalletCancelled) return e.message || t("trade.err.cancelled");
  if (e instanceof TradeError) return t(BY_CODE[e.code] ?? "err.generic");
  if (e instanceof ApiRequestError) {
    const f = e.failure;
    if (f.kind === "network") return t("trade.err.network");
    if (f.kind === "http") {
      const key = BY_CODE[f.code];
      if (f.code === "above_size_cap") return t("trade.err.aboveSizeCap", { cap: capOf(f.message) ? `$${capOf(f.message)}` : t("trade.err.smallCap") });
      if (key) return t(key);
      if (f.status === 400 && f.message) return f.message;
    }
    return t("err.generic");
  }
  if (e instanceof Error && e.message) return e.message;
  return t("err.generic");
}

/** The error code behind a failure, for flows that branch on it (e.g. not_registered). */
export function codeOf(e: unknown): string | null {
  if (e instanceof TradeError) return e.code;
  if (e instanceof ApiRequestError && e.failure.kind === "http") return e.failure.code;
  return null;
}
