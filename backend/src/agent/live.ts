/**
 * The trader's open positions on the live venue (Phoenix), for the agent's read-only tools.
 *
 * One read of their Phoenix account, synced to positions rows so each live position has the same
 * uuid the alerts and plans use. Read-only: nothing here builds, signs or sends anything.
 *
 * The venue is read when the service runs on it, or when the user already has a live position
 * the agent watches; otherwise nobody's Phoenix account is touched.
 */
import type { Db } from '../db/index.js';
import type { PaperPosition } from '../perps/paper/adapter.js';
import type { Position } from '../perps/types.js';
import { syncVenueRows, VENUE_ADAPTER } from './venue.js';

export interface VenueReader {
  getPositions(wallet: string): Promise<Position[]>;
  accountState?(wallet: string): Promise<{ registered: boolean; freeCollateralUsd: number }>;
}

export interface LiveDeps {
  db: Db;
  now: () => Date;
  venue?: VenueReader;
  /** True when the service trades on the venue: every signed-in user's account is read. */
  venueAlways?: boolean;
}

/** A live position shaped like a practice one, with the positions row uuid as its id. */
export type LivePosition = PaperPosition & { venueId: string };

export interface LiveRead {
  positions: LivePosition[];
  wallet: string | null;
  /** False when this user's venue account was not read at all. */
  read: boolean;
  error: string | null;
}

const NONE: LiveRead = { positions: [], wallet: null, read: false, error: null };
const TTL_MS = 4000;
const cache = new WeakMap<VenueReader, Map<string, { at: number; value: Promise<LiveRead> }>>();

async function read(deps: LiveDeps, userId: string): Promise<LiveRead> {
  const venue = deps.venue!;
  const { rows } = await deps.db.query<{ wallet_address: string }>(`select wallet_address from users where id = $1`, [userId]);
  const wallet = rows[0]?.wallet_address;
  if (!wallet) return NONE;
  const db = deps.db.asUser(userId);
  if (!deps.venueAlways) {
    const open = await db.query(`select 1 from positions where user_id = $1 and adapter = $2 and status = 'open' limit 1`, [userId, VENUE_ADAPTER]);
    if (!open.rows.length) return NONE;
  }
  try {
    const positions = await venue.getPositions(wallet);
    const synced = await syncVenueRows(db, userId, positions, deps.now());
    const out: LivePosition[] = [];
    for (const p of positions) {
      const row = synced.get(p.id);
      if (!row) continue;
      out.push({ ...p, id: row.id, venueId: p.id, openedAt: row.opened_at, status: 'open', closedAt: null, closePrice: null, closeReason: null, realizedPnlUsd: null, userId });
    }
    return { positions: out, wallet, read: true, error: null };
  } catch (err) {
    return { positions: [], wallet, read: true, error: (err as Error).message };
  }
}

/** Live positions for one user. Reads within a few seconds of each other share one venue call. */
export function livePositions(deps: LiveDeps, userId: string): Promise<LiveRead> {
  if (!deps.venue) return Promise.resolve(NONE);
  let byUser = cache.get(deps.venue);
  if (!byUser) cache.set(deps.venue, (byUser = new Map()));
  const hit = byUser.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = read(deps, userId).catch((err) => ({ ...NONE, read: true, error: (err as Error).message }));
  byUser.set(userId, { at: Date.now(), value });
  return value;
}

export const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** One live position by its row uuid or its venue id (phoenix:0:SOL). */
export async function livePosition(deps: LiveDeps, userId: string, id: string): Promise<LivePosition | null> {
  if (!id) return null;
  const live = await livePositions(deps, userId);
  return live.positions.find((p) => p.id === id || p.venueId === id) ?? null;
}
