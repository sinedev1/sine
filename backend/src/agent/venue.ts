/**
 * Plans on the live venue (Phoenix). Phoenix positions have ids like phoenix:0:SOL and live only
 * on the venue, so each one the agent watches gets a positions row (adapter 'phoenix',
 * external_id = the venue id). Theses, triggers and messages hang off that row's uuid exactly
 * as they do for paper positions. Read-only: nothing here builds, signs or sends anything.
 *
 * The row opens when the position is first seen and closes when the venue no longer reports the
 * position. Adds, reductions and the close are kept as events, and the close gets an estimated
 * result at once; the venue's position history (record/service.ts) later sets the true open time
 * and the exact result, fees and funding.
 */
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';
import type { Position, Side } from '../perps/types.js';
import { estimateClose, priceResult, sizeChange } from '../record/math.js';

export const VENUE_ADAPTER = 'phoenix';

/** A Phoenix position id: phoenix:<subaccount>:<symbol>. */
export const isVenueId = (id: string) => /^phoenix:\d+:[A-Za-z0-9._-]{1,32}$/.test(id);

export interface VenueRow {
  id: string;
  external_id: string;
  opened_at: string | null;
  horizon_class: 'short' | 'medium' | 'long' | null;
}

/** Open rows for these venue ids (no writes). Keyed by venue id. */
export async function venueRows(db: Db, userId: string, externalIds: string[]): Promise<Map<string, VenueRow>> {
  if (!externalIds.length) return new Map();
  const { rows } = await db.query<{ id: string; external_id: string; opened_at: unknown; horizon_class: VenueRow['horizon_class'] }>(
    `select id, external_id, opened_at, horizon_class from positions
     where user_id = $1 and adapter = $2 and status = 'open' and external_id = any($3::text[])`,
    [userId, VENUE_ADAPTER, externalIds],
  );
  return new Map(rows.map((r) => [r.external_id, { id: r.id, external_id: r.external_id, opened_at: iso(r.opened_at), horizon_class: r.horizon_class }]));
}

/** The open row for one venue position, created when missing and kept in step with the venue. */
export async function ensureVenueRow(db: Db, userId: string, p: Position, now: Date): Promise<VenueRow> {
  const ts = now.toISOString();
  const existing = (await venueRows(db, userId, [p.id])).get(p.id);
  if (existing) {
    const { rows } = await db.query<{ side: string; size: unknown; entry_price: unknown }>(`select side, size, entry_price from positions where id = $1`, [existing.id]);
    const before = rows[0];
    if (before?.side === p.side) {
      // A size change between two reads is an add or a reduction: kept as an estimated event (the
      // venue's own history replaces it with the exact fill when it is imported).
      const change = sizeChange(Number(before.size), p.size);
      if (change) {
        const reduced = change === 'reduced' ? Number(before.size) - p.size : 0;
        const est = change === 'reduced' && p.markPrice !== null ? priceResult(p.side, Number(before.entry_price), p.markPrice, reduced) : null;
        await recordEvent(db, userId, existing.id, {
          at: ts,
          kind: change,
          size_before: Number(before.size),
          size_after: p.size,
          price: p.markPrice,
          realized_pnl: est,
          quality: 'estimate',
          source: 'sync',
          key: `sync:${change}:${ts}`,
        });
        if (est !== null) await db.query(`update positions set realized_pnl = coalesce(realized_pnl, 0) + $2 where id = $1`, [existing.id, est]);
      }
      await db.query(
        `update positions set size = $2, entry_price = $3, leverage = $4, liq_price = $5, collateral = $6,
           last_mark = coalesce($7, last_mark), max_leverage = greatest(coalesce(max_leverage, 0), $4) where id = $1`,
        [existing.id, p.size, p.entryPrice, p.leverage, p.liqPrice, p.collateralUsd, p.markPrice],
      );
      return existing;
    }
    // Same venue id on the other side: the old position closed and a new one opened.
    await closeWithEstimate(db, userId, existing.id, p.markPrice, now);
  }
  const ins = await db.query<{ id: string }>(
    `insert into positions (user_id, market, side, size, entry_price, leverage, liq_price, collateral, opened_at, adapter, external_id, status, max_leverage, last_mark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open', $6, $12)
     on conflict (user_id, adapter, external_id) where external_id is not null and status = 'open' do nothing returning id`,
    [userId, p.market, p.side, p.size, p.entryPrice, p.leverage, p.liqPrice, p.collateralUsd, ts, VENUE_ADAPTER, p.id, p.markPrice],
  );
  if (ins.rows[0]) {
    await recordEvent(db, userId, ins.rows[0].id, { at: ts, kind: 'opened', size_before: 0, size_after: p.size, price: p.entryPrice, realized_pnl: null, quality: 'estimate', source: 'sync', key: 'sync:opened' });
  }
  return (await venueRows(db, userId, [p.id])).get(p.id)!;
}

interface NewEvent {
  at: string;
  kind: 'opened' | 'added' | 'reduced' | 'closed';
  size_before: number | null;
  size_after: number | null;
  price: number | null;
  realized_pnl: number | null;
  quality: 'exact' | 'estimate';
  source: 'sine' | 'sync' | 'venue';
  key: string;
  liquidation?: boolean;
  fees?: number | null;
  funding?: number | null;
}

/** Store one event of a position's story (idempotent on its key). */
export async function recordEvent(db: Db, userId: string, positionId: string, e: NewEvent): Promise<void> {
  await db.query(
    `insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, realized_pnl, fees, funding, liquidation, quality, source, external_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict (position_id, external_key) do nothing`,
    [positionId, userId, e.at, e.kind, e.size_before, e.size_after, e.price, e.realized_pnl, e.fees ?? null, e.funding ?? null, e.liquidation ?? false, e.quality, e.source, e.key],
  );
}

/**
 * sine saw a venue position close (gone at the venue, or flipped to the other side): record it at
 * once with an estimated result from the stored entry price, size and the best price it has, the
 * close quote of a close built in sine when there is one, else the last mark it saw. The venue's own
 * history replaces the estimate with the exact figures when it is imported (record/service.ts).
 */
export async function closeWithEstimate(db: Db, userId: string, rowId: string, fallbackMark: number | null, now: Date): Promise<void> {
  const ts = now.toISOString();
  const { rows } = await db.query<{ side: Side; size: unknown; entry_price: unknown; last_mark: unknown; opened_at: unknown; external_id: string; market: string; realized_pnl: unknown }>(
    `select side, size, entry_price, last_mark, opened_at, external_id, market, realized_pnl from positions where id = $1 and status = 'open'`,
    [rowId],
  );
  const r = rows[0];
  if (!r) return;
  // A reduce-only close sine built and the chain confirmed since the position opened.
  const viaSine = await db.query<{ mark: unknown }>(
    `select (request->>'mark_price') as mark from pending_txs
     where user_id = $1 and adapter = 'phoenix' and kind = 'close' and result->>'status' = 'confirmed'
       and (request->>'position_id' = $2 or (request->>'position_id' is null and request->>'market' = $3)) and created_at >= $4
     order by created_at desc limit 1`,
    [userId, r.external_id, r.market, iso(r.opened_at)],
  );
  const quote = nn(viaSine.rows[0]?.mark);
  const exit = quote ?? nn(r.last_mark) ?? fallbackMark;
  const size = Number(r.size);
  const est = estimateClose({ side: r.side, entry: Number(r.entry_price), size, exit });
  const earlier = nn(r.realized_pnl) ?? 0;
  const gross = est.gross_usd === null ? null : earlier + est.gross_usd;
  await db.query(
    `update positions set status = 'closed', closed_at = $2, close_price = $3, realized_pnl = $4, result_quality = $5, closed_via = $6
     where id = $1 and status = 'open'`,
    [rowId, ts, exit, gross, est.quality, viaSine.rows.length ? 'sine' : 'outside'],
  );
  await recordEvent(db, userId, rowId, { at: ts, kind: 'closed', size_before: size, size_after: 0, price: exit, realized_pnl: est.gross_usd, quality: 'estimate', source: 'sync', key: 'sync:closed' });
}

/**
 * Bring the user's venue rows in line with what Phoenix reports now: create or update one row per
 * open position and close rows for positions that are gone (closed in sine, in another app, or
 * liquidated), each with an estimated result until the venue's history is imported. Only call it
 * with a successful read.
 */
export async function syncVenueRows(db: Db, userId: string, positions: Position[], now: Date): Promise<Map<string, VenueRow>> {
  const out = new Map<string, VenueRow>();
  for (const p of positions) out.set(p.id, await ensureVenueRow(db, userId, p, now));
  const gone = await db.query<{ id: string }>(
    `select id from positions where user_id = $1 and adapter = $2 and status = 'open' and not (external_id = any($3::text[]))`,
    [userId, VENUE_ADAPTER, positions.map((p) => p.id)],
  );
  for (const g of gone.rows) await closeWithEstimate(db, userId, g.id, null, now);
  return out;
}

/** Venue id for each positions uuid that is a venue row (for showing the id the app knows). */
export async function externalIds(db: Db, ids: string[]): Promise<Map<string, string>> {
  const uuids = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!uuids.length) return new Map();
  const { rows } = await db.query<{ id: string; external_id: string }>(
    `select id, external_id from positions where id = any($1::uuid[]) and adapter = $2 and external_id is not null`,
    [uuids, VENUE_ADAPTER],
  );
  return new Map(rows.map((r) => [r.id, r.external_id]));
}
