/**
 * Shapes inside the API's free-form objects. The contract types `card` (close
 * check-in), `data` (recap) and `evidence` as open objects; these are the
 * fields the backend fills today (backend/src/agent/checkin.ts and digest.ts,
 * 4 Dec 2026). Every field is read defensively: a missing one hides its line.
 */
import type { AgentMessage } from "./types";
import { priceText } from "../lib/format";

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

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The trigger behind an alert, as stored in its evidence (backend/src/agent/messages.ts). */
const triggerOf = (m: AgentMessage) => obj(m.evidence?.trigger);
const snapshotOf = (m: AgentMessage) => obj(triggerOf(m)?.data_snapshot);

/**
 * The market a feed message is about, from the trigger snapshot it was written
 * from: position.market for position triggers (the snapshot's `market` is the
 * market's figures, an object), else a plain market or symbol string.
 */
export function messageMarket(m: AgentMessage): string | null {
  const snap = snapshotOf(m);
  return str(obj(snap?.position)?.market) ?? str(snap?.market) ?? str(obj(snap?.market)?.symbol) ?? str(snap?.symbol) ?? str(obj(m.card)?.market);
}

/** One line of "why this note": a plain label and its value. */
export type EvidenceRow = { label: string; value: string };

export type AlertEvidence = {
  /** what was checked, e.g. "Close to liquidation" (the settings label of the trigger kind) */
  kind: string;
  firedAt: string | null;
  market: string | null;
  /** the condition the trigger tested, with the figure it saw */
  condition: EvidenceRow[];
  /** the market and the position at that moment */
  atTheTime: EvidenceRow[];
  /** who wrote the words: the model or a template */
  writtenBy: "llm" | "template" | null;
  /** price feed the figures came from (CoinGecko, the venue) */
  source: string | null;
};

const pct = (v: number, d = 2) => `${v.toFixed(d)}%`;

/**
 * What an alert's evidence really holds, in plain rows. Only fields that are
 * present become rows; null when the message carries no trigger snapshot.
 * `labels` maps a trigger kind to its plain name (from strings.ts).
 */
export function alertEvidence(m: AgentMessage, labels: Record<string, string>, words: Record<string, string>): AlertEvidence | null {
  const trig = triggerOf(m);
  const snap = snapshotOf(m);
  if (!trig || !snap) return null;
  const kind = str(trig.kind) ?? m.kind;
  const market = messageMarket(m);
  const p = obj(snap.position);
  const mk = obj(snap.market);
  const price = (v: unknown) => {
    const x = num(v);
    return x === null ? null : market ? priceText(market, x) : `$${x}`;
  };
  const condition: EvidenceRow[] = [];
  const add = (rows: EvidenceRow[], label: string, value: string | null) => value !== null && rows.push({ label, value });

  switch (kind) {
    case "liq_distance":
      add(condition, words.liqRule, num(snap.level_pct) !== null ? pct(num(snap.level_pct)!, 0) : null);
      add(condition, words.liqSaw, num(p?.liq_distance_pct) !== null ? pct(num(p?.liq_distance_pct)!, 1) : null);
      break;
    case "abnormal_move":
    case "normal_move":
      add(condition, words.moveRule, num(snap.threshold_sigma) !== null ? `${num(snap.threshold_sigma)}σ` : null);
      add(condition, words.moveSaw, num(snap.z_score) !== null ? `${num(snap.z_score)!.toFixed(1)}σ` : null);
      add(condition, words.move24h, num(mk?.change_24h_pct) !== null ? pct(num(mk?.change_24h_pct)!) : null);
      add(condition, words.usualDay, num(mk?.daily_stdev_pct) !== null ? pct(num(mk?.daily_stdev_pct)!) : null);
      break;
    case "funding_extreme":
      add(condition, words.fundingRule, num(snap.threshold_percentile) !== null ? `${num(snap.threshold_percentile)}th` : null);
      add(condition, words.fundingSaw, num(mk?.funding_percentile) !== null ? `${num(mk?.funding_percentile)}th` : null);
      add(condition, words.fundingRate, num(mk?.funding_rate_pct_per_hour) !== null ? `${pct(num(mk?.funding_rate_pct_per_hour)!, 4)} ${words.perHour}` : null);
      break;
    case "oi_shift":
      add(condition, words.oiRule, num(snap.threshold_1h_pct) !== null ? pct(num(snap.threshold_1h_pct)!, 0) : null);
      add(condition, words.oiSaw, num(mk?.oi_change_1h_pct) !== null ? pct(num(mk?.oi_change_1h_pct)!) : null);
      break;
    case "invalidation_hit": {
      const inv = obj(snap.invalidation);
      if (inv && str(inv.type) && market) add(condition, words.planRule, invalidationLabel({ type: String(inv.type), params: obj(inv.params) ?? {} }, market));
      // what the check saw (backend invalidationHit: observed)
      const seen = obj(inv?.observed);
      const elapsed = num(seen?.elapsed_hours);
      const fr = num(seen?.funding_rate_pct);
      const oi = num(seen?.oi_change_pct);
      add(
        condition,
        words.planSaw,
        price(seen?.mark_price) ??
          (elapsed !== null ? `${Math.round(elapsed)} ${words.hours}` : null) ??
          (fr !== null ? `${pct(fr, 4)} ${words.perHours.replace("{h}", String(num(seen?.per_hours) ?? 8))}` : null) ??
          (oi !== null ? pct(oi) : null),
      );
      const why = str(obj(snap.thesis)?.reasoning);
      add(condition, words.yourWords, why ? `“${why}”` : null);
      break;
    }
    case "horizon_reached": {
      const ends = str(snap.horizon_ends_at);
      add(condition, words.horizonRule, ends ? new Date(ends).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null);
      break;
    }
    default:
      break;
  }

  const atTheTime: EvidenceRow[] = [];
  add(atTheTime, words.price, price(mk?.price) ?? price(p?.mark_price));
  add(atTheTime, words.entry, price(p?.entry_price));
  add(atTheTime, words.liquidation, price(p?.liq_price));
  if (p && str(p.side)) add(atTheTime, words.position, `${p.side === "long" ? words.long : words.short}${num(p.leverage) !== null ? ` ${num(p.leverage)}×` : ""}`);

  const gen = str(m.evidence?.generator) ?? m.generator ?? null;
  const fundingSource = str(mk?.funding_source);
  return {
    kind: labels[kind] ?? m.title,
    firedAt: str(trig.fired_at) ?? m.created_at,
    market,
    condition,
    atTheTime,
    writtenBy: gen === "llm" || gen === "template" ? gen : null,
    source: fundingSource,
  };
}

const fmt = (market: string, v: unknown) => (typeof v === "number" && Number.isFinite(v) ? priceText(market, v) : `$${String(v ?? "")}`);

/** A plain label for a typed invalidation condition. */
export function invalidationLabel(i: { type: string; params: Record<string, unknown> }, market: string): string {
  const p = i.params;
  switch (i.type) {
    case "price_level":
      return `${market} ${p.direction === "above" ? "at or above" : "at or below"} ${fmt(market, p.price)}`;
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
