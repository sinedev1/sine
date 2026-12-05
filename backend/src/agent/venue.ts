/**
 * Plans on the live venue (Phoenix). Phoenix positions have ids like phoenix:0:SOL and live only
 * on the venue, so each one the agent watches gets a positions row (adapter 'phoenix',
 * external_id = the venue id). Theses, triggers and messages hang off that row's uuid exactly
 * as they do for paper positions. Read-only: nothing here builds, signs or sends anything.
 *
 * The row opens when the position is first seen (Phoenix does not report an open time) and
 * closes when the venue no longer reports the position.
 */
import type { Db } from '../db/index.js';
import { iso } from '../db/index.js';
import type { Position } from '../perps/types.js';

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
    const { rows } = await db.query<{ side: string }>(`select side from positions where id = $1`, [existing.id]);
    if (rows[0]?.side === p.side) {
      await db.query(`update positions set size = $2, entry_price = $3, leverage = $4, liq_price = $5, collateral = $6 where id = $1`, [
        existing.id,
        p.size,
        p.entryPrice,
        p.leverage,
        p.liqPrice,
        p.collateralUsd,
      ]);
      return existing;
    }
    // Same venue id on the other side: the old position closed and a new one opened.
    await db.query(`update positions set status = 'closed', closed_at = $2 where id = $1 and status = 'open'`, [existing.id, ts]);
  }
  await db.query(
    `insert into positions (user_id, market, side, size, entry_price, leverage, liq_price, collateral, opened_at, adapter, external_id, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open')
     on conflict (user_id, adapter, external_id) where external_id is not null and status = 'open' do nothing`,
    [userId, p.market, p.side, p.size, p.entryPrice, p.leverage, p.liqPrice, p.collateralUsd, ts, VENUE_ADAPTER, p.id],
  );
  return (await venueRows(db, userId, [p.id])).get(p.id)!;
}

/**
 * Bring the user's venue rows in line with what Phoenix reports now: create or update one row per
 * open position and close rows for positions that are gone. Only call it with a successful read.
 */
export async function syncVenueRows(db: Db, userId: string, positions: Position[], now: Date): Promise<Map<string, VenueRow>> {
  const out = new Map<string, VenueRow>();
  for (const p of positions) out.set(p.id, await ensureVenueRow(db, userId, p, now));
  await db.query(
    `update positions set status = 'closed', closed_at = $3
     where user_id = $1 and adapter = $2 and status = 'open' and not (external_id = any($4::text[]))`,
    [userId, VENUE_ADAPTER, now.toISOString(), positions.map((p) => p.id)],
  );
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
