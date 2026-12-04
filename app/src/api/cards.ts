/**
 * Shapes inside the API's free-form objects. The contract types `card` (close
 * check-in), `data` (recap) and `evidence` as open objects; these are the
 * fields the backend fills today (backend/src/agent/checkin.ts and digest.ts,
 * 4 Dec 2026). Every field is read defensively: a missing one hides its line.
 */
import type { AgentMessage } from "./types";

export type CheckinCardData = {
  thesis?: { recorded?: boolean; in_your_words?: string | null; horizon_ends_at?: string | null; horizon_elapsed_pct?: number | null; target?: number | null };
  invalidation?: {
    status?: "hit" | "not_hit" | "none_set" | "no_thesis";
    conditions?: { type: string; description: string; status: string; evaluated: boolean; distance_pct: number | null }[];
  };
  move?: { since_entry_pct?: number | null; frequency_sentence?: string | null; once_every_days?: number | null };
  changes_since_entry?: string[];
  liquidation?: { price?: number | null; distance_pct?: number | null };
  pnl?: { pct_of_collateral?: number | null; hidden?: boolean };
};

export type DigestData = {
  period?: { start: string; end: string; cadence: string };
  portfolio?: { equity_start_usd: number | null; equity_end_usd: number | null; result_usd: number | null; result_pct: number | null };
  activity?: { opened: number; closed: number; liquidated: number; alerts: number };
  positions?: {
    position_id: string;
    market: string;
    side: string;
    group: "active" | "long_term";
    move_since_entry_pct: number | null;
    liquidation_distance_pct: number | null;
    thesis: { recorded: boolean; in_your_words: string | null; status: "intact" | "invalidation_hit" | "horizon_reached" | "no_conditions" | "no_thesis"; conditions: number; hit: number };
  }[];
  attention?: string[];
};

/** The market a feed message is about, from the trigger snapshot it was written from. */
export function messageMarket(m: AgentMessage): string | null {
  const snap = (m.evidence?.trigger as { data_snapshot?: Record<string, unknown> } | undefined)?.data_snapshot;
  const v = snap?.market ?? snap?.symbol ?? (m.card as Record<string, unknown> | null)?.market;
  return typeof v === "string" ? v : null;
}

const fmt = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : String(v ?? ""));

/** A plain label for a typed invalidation condition. */
export function invalidationLabel(i: { type: string; params: Record<string, unknown> }, market: string): string {
  const p = i.params;
  switch (i.type) {
    case "price_level":
      return `${market} ${p.direction === "above" ? "at or above" : "at or below"} $${fmt(p.price)}`;
    case "time_elapsed": {
      const h = Number(p.hours);
      return h >= 48 && h % 24 === 0 ? `${h / 24} days pass` : `${h} hours pass`;
    }
    case "funding_above":
      return `Funding above ${p.rate_pct}% per ${p.per_hours ?? 8} hours`;
    case "oi_drop":
      return `Open interest falls ${p.pct}% in ${p.window ?? "24h"}`;
    case "custom_text":
      return String(p.text ?? "");
    default:
      return i.type;
  }
}
