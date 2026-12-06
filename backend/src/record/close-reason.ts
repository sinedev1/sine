/**
 * The trader's own one-tap reason for closing a position, kept on its positions row for the
 * debrief. Given with the close (POST /tx/confirm reason) or afterwards (POST /positions/{id}/close-reason).
 * Re-exported by agent/checkin.ts, the close check-in it belongs with.
 */
import type { Db } from '../db/index.js';

/** The trader's own one-tap reason for closing a position (row uuid), if they gave one. */
export async function closeReason(db: Db, rowId: string): Promise<string | null> {
  const { rows } = await db.query<{ close_note: string | null }>(`select close_note from positions where id = $1`, [rowId]);
  const note = rows[0]?.close_note?.trim();
  return note ? note : null;
}

/** Store the trader's one-tap reason for closing (row uuid). Blank clears it. */
export async function saveCloseReason(db: Db, rowId: string, reason: string | null): Promise<void> {
  const note = reason?.trim().slice(0, CLOSE_REASON_MAX) || null;
  await db.query(`update positions set close_note = $2 where id = $1`, [rowId, note]);
}


export const CLOSE_REASON_MAX = 140;
