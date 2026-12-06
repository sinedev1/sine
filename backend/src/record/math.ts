/**
 * The trade record's arithmetic. Pure functions only (no database, no network, no model).
 *
 * Conventions used across the record:
 * - gross: price result before fees and funding (what the fills realized).
 * - fees: fees paid, USD (negative = net rebate).
 * - funding: funding paid, USD (negative = received), the same sign as Position.fundingPaidUsd.
 * - net = gross − fees − funding. This is `realized_pnl_usd` on a closed position.
 *
 * Quality: "exact" when every term comes from fills (paper fills, or the venue's own position
 * history); "estimate" when the result was worked out by sine from the stored entry price, size and
 * the last price it saw (fees and funding are then unknown, so net is null and the estimate is gross);
 * "unknown" when nothing could be had.
 */
import type { Side } from '../perps/types.js';
import type { PhoenixPositionEvent, PhoenixPositionSummary } from '../perps/phoenix/types.js';

export type ResultQuality = 'exact' | 'estimate' | 'unknown';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const num = (s: string | null | undefined): number | null => {
  if (s === null || s === undefined || s === '') return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};
/** Cents, without float noise. */
export const usd = (x: number) => Math.round(x * 1e6) / 1e6 + 0;

export interface ResultTerms {
  gross_usd: number | null;
  fees_usd: number | null;
  funding_usd: number | null;
  /** gross − fees − funding; null unless all three are known. */
  net_usd: number | null;
  quality: ResultQuality;
}

/** Net from its terms; null unless every term is known. */
export function netOf(gross: number | null, fees: number | null, funding: number | null): number | null {
  if (!fin(gross) || !fin(fees) || !fin(funding)) return null;
  return usd(gross - fees - funding);
}

/** Price result of `size` base units from entry to exit, before fees and funding. */
export function priceResult(side: Side, entry: number, exit: number, size: number): number {
  return usd((exit - entry) * size * (side === 'short' ? -1 : 1));
}

/**
 * Best known result of a closed position: the net when fees and funding are known, otherwise the
 * gross estimate (and quality says which). This is the number counted in tallies.
 */
export function resultOf(t: ResultTerms): number | null {
  if (t.quality === 'unknown') return null;
  return t.net_usd ?? t.gross_usd;
}

/**
 * The estimate sine records when it sees a venue position close (or shrink) without the venue's
 * figures: price result of the closed size from the stored entry to the last price it saw.
 */
export function estimateClose(a: { side: Side; entry: number; size: number; exit: number | null }): ResultTerms {
  if (!fin(a.exit) || !(a.exit > 0) || !fin(a.entry) || !(a.size > 0)) {
    return { gross_usd: null, fees_usd: null, funding_usd: null, net_usd: null, quality: 'unknown' };
  }
  return { gross_usd: priceResult(a.side, a.entry, a.exit, a.size), fees_usd: null, funding_usd: null, net_usd: null, quality: 'estimate' };
}

// ---------------------------------------------------------------- the venue's position history

export interface VenueRecord {
  venue_position_id: string;
  subaccount: number;
  market: string;
  side: Side;
  status: 'open' | 'closed';
  opened_at: string;
  closed_at: string | null;
  /** Largest size held, base units. */
  size: number;
  entry_price: number;
  exit_price: number | null;
  liquidated: boolean;
  /** "Closed by take-profit", "Auto-deleveraged", ... null for an ordinary close. */
  close_kind: string | null;
  terms: ResultTerms;
  /** The venue says its history does not cover the whole position. */
  complete: boolean;
}

/**
 * One venue position summary as the record keeps it. Phoenix gives realized P&L, fees and funding
 * per position (netPnl = realizedPnl + fundingPayment − fees), so a complete closed position is exact.
 * Funding flips sign: the venue reports it received-positive, the record keeps it paid-positive.
 */
export function fromVenueSummary(s: PhoenixPositionSummary): VenueRecord | null {
  if (s.side !== 'long' && s.side !== 'short') return null;
  if (s.status !== 'open' && s.status !== 'closed') return null;
  const gross = num(s.realizedPnl);
  const fees = num(s.fees);
  const fundingReceived = num(s.fundingPayment);
  const funding = fundingReceived === null ? null : usd(-fundingReceived);
  const net = num(s.netPnl);
  const closed = s.status === 'closed';
  const exact = closed && s.complete && gross !== null && fees !== null && funding !== null;
  const liquidated = s.closeReason === 'liquidated' || s.closeReason === 'adl';
  return {
    venue_position_id: s.positionId,
    subaccount: s.subaccountIndex,
    market: s.marketSymbol,
    side: s.side,
    status: s.status,
    opened_at: new Date(s.openedAt).toISOString(),
    closed_at: s.closedAt ? new Date(s.closedAt).toISOString() : null,
    size: num(s.peakSize) ?? num(s.entrySize) ?? 0,
    entry_price: num(s.avgEntryPrice) ?? 0,
    exit_price: num(s.avgExitPrice),
    liquidated,
    close_kind: CLOSE_KIND[s.closeReason ?? ''] ?? null,
    terms: {
      gross_usd: gross,
      fees_usd: fees,
      funding_usd: funding,
      // The venue's own net when given (it is the same formula); ours from the terms otherwise.
      net_usd: closed ? (net ?? netOf(gross, fees, funding)) : null,
      quality: closed ? (exact ? 'exact' : gross !== null ? 'estimate' : 'unknown') : 'unknown',
    },
    complete: s.complete,
  };
}

const CLOSE_KIND: Record<string, string> = {
  liquidated: 'Liquidated',
  adl: 'Auto-deleveraged by the venue',
  takeProfit: 'Closed by your take-profit',
  stopLoss: 'Closed by your stop-loss',
  marketSettled: 'Settled when the market closed',
  reversed: 'Reversed into the other side',
};

export interface RecordEvent {
  at: string;
  kind: 'opened' | 'added' | 'reduced' | 'closed';
  size_before: number;
  size_after: number;
  price: number | null;
  realized_pnl: number | null;
  /** Paid, negative = received (record convention). */
  funding: number | null;
  liquidation: boolean;
  external_key: string;
}

/** The venue's events for one position as record events. Funding-only events are left out. */
export function fromVenueEvents(events: PhoenixPositionEvent[]): RecordEvent[] {
  const out: RecordEvent[] = [];
  for (const e of events) {
    const kind = e.kind === 'open' ? 'opened' : e.kind === 'increase' ? 'added' : e.kind === 'reduce' ? 'reduced' : e.kind === 'close' ? 'closed' : null;
    if (!kind) continue;
    const funding = num(e.fundingPayment);
    out.push({
      at: new Date(e.timestamp).toISOString(),
      kind,
      size_before: Math.abs(num(e.sizeBefore) ?? 0),
      size_after: Math.abs(num(e.sizeAfter) ?? 0),
      price: num(e.price),
      realized_pnl: num(e.realizedPnl),
      funding: funding === null ? null : usd(-funding),
      liquidation: Boolean(e.liquidated),
      external_key: `venue:${e.eventId}`,
    });
  }
  return out;
}

/** A row sine keeps for a venue position (what matching needs). */
export interface RowForMatch {
  id: string;
  /** phoenix:<subaccount>:<symbol> */
  external_id: string;
  side: Side;
  status: 'open' | 'closed' | 'liquidated';
  opened_at: string;
  closed_at: string | null;
  venue_position_id: string | null;
}

/** Slack for clock differences between the venue's timestamps and when sine saw a change. */
export const MATCH_SLACK_MS = 5 * 60_000;

export function parseVenueId(id: string): { subaccount: number; market: string } | null {
  const m = id.match(/^phoenix:(\d+):([A-Za-z0-9._-]{1,32})$/);
  return m ? { subaccount: Number(m[1]), market: m[2]! } : null;
}

/**
 * The venue position a row of sine's stands for. A row already matched keeps its id. An open row is
 * the open venue position on the same subaccount, market and side. A closed row is the closed venue
 * position on the same subaccount, market and side whose life overlaps the row's: opened no later
 * than sine first saw it and closed no later than sine saw it gone (each within the slack), the one
 * that closed nearest to when sine saw it gone. null when nothing fits.
 */
export function matchVenue(row: RowForMatch, venue: VenueRecord[], taken: Set<string> = new Set()): VenueRecord | null {
  if (row.venue_position_id) return venue.find((v) => v.venue_position_id === row.venue_position_id) ?? null;
  const key = parseVenueId(row.external_id);
  if (!key) return null;
  const same = venue.filter((v) => v.subaccount === key.subaccount && v.market === key.market && v.side === row.side && !taken.has(v.venue_position_id));
  if (row.status === 'open') return same.find((v) => v.status === 'open') ?? null;
  if (!row.closed_at) return null;
  const opened = new Date(row.opened_at).getTime();
  const closed = new Date(row.closed_at).getTime();
  let best: VenueRecord | null = null;
  let bestGap = Infinity;
  for (const v of same) {
    if (v.status !== 'closed' || !v.closed_at) continue;
    const vo = new Date(v.opened_at).getTime();
    const vc = new Date(v.closed_at).getTime();
    if (vo > opened + MATCH_SLACK_MS) continue;
    if (vc > closed + MATCH_SLACK_MS || vc < opened - MATCH_SLACK_MS) continue;
    const gap = Math.abs(closed - vc);
    if (gap < bestGap) {
      best = v;
      bestGap = gap;
    }
  }
  return best;
}

/** How a size change seen between two venue reads is recorded. null when the size did not change. */
export function sizeChange(before: number, after: number, tolerance = 1e-9): 'added' | 'reduced' | null {
  if (!(Math.abs(after - before) > tolerance * Math.max(1, Math.abs(before)))) return null;
  return after > before ? 'added' : 'reduced';
}

// ---------------------------------------------------------------- formatting

/** "6h 24m", "3d 4h", "12m", "under a minute". */
export function heldLabel(ms: number): string {
  if (!fin(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h}h ${min % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}
