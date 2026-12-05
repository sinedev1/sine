/**
 * Guided first run. After a user's first practice position is open, the agent says once, in the
 * chat, what it will now watch. Template only (no model call). Sent at most once per user; never
 * when the agent is switched off.
 */
import type { Db } from '../db/index.js';
import { loadSettings } from './settings.js';
import { loadThesis, type Thesis } from './thesis.js';

const MARKER = 'welcome_first_position';

export function welcomeText(market: string, side: 'long' | 'short', thesis: Thesis | null): string {
  const watching = `I'm now watching your ${market} ${side} and how close it gets to its liquidation price.`;
  if (!thesis) return `${watching} Write a plan for it and I'll also tell you when a line you set is reached.`;
  const lines = thesis.invalidations.filter((i) => i.type !== 'custom_text' && i.status === 'active').length + (thesis.horizon_ends_at ? 1 : 0);
  if (lines) return `I'm now watching your ${market} ${side}: how close it gets to its liquidation price, and the ${lines === 1 ? 'line' : 'lines'} in your plan.`;
  return `${watching} Your plan has no line I can check yet; add a price or a time and I'll watch that too.`;
}

/** Post the first-run message if this is the user's first practice position. Returns whether it posted. */
export async function maybeWelcome(rootDb: Db, userId: string, now: Date): Promise<boolean> {
  const db = rootDb.asUser(userId);
  const mark = await db.query(`select 1 from trigger_state where user_id = $1 and key = $2`, [userId, MARKER]);
  if (mark.rows.length) return false;
  const { rows } = await db.query<{ id: string; market: string; side: 'long' | 'short'; status: string; total: unknown }>(
    `select id, market, side, status, count(*) over () as total from positions where user_id = $1 and adapter = 'paper' order by opened_at limit 1`,
    [userId],
  );
  const first = rows[0];
  // Only a user whose one and only practice position is open now.
  if (!first || Number(first.total) !== 1 || first.status !== 'open') return false;
  const settings = await loadSettings(db, userId);
  if (!settings.agent_enabled) return false;
  const thesis = await loadThesis(db, first.id);
  const ts = now.toISOString();
  await db.transaction(async (tx) => {
    const claim = await tx.query(
      `insert into trigger_state (user_id, key, value, updated_at) values ($1, $2, $3, $4) on conflict (user_id, key) do nothing returning key`,
      [userId, MARKER, JSON.stringify({ position_id: first.id }), ts],
    );
    if (!claim.rows.length) return;
    await tx.query(
      `insert into agent_chat_messages (user_id, role, text, generator, position_id, market, evidence, created_at) values ($1, 'assistant', $2, 'template', $3, $4, $5, $6)`,
      [userId, welcomeText(first.market, first.side, thesis), first.id, first.market, JSON.stringify({ kind: 'first_position', has_plan: Boolean(thesis) }), ts],
    );
  });
  return true;
}
