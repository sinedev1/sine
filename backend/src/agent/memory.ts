/**
 * What sine remembers about the trader, shown honestly: the free-form notes the chat is given (the
 * trader's own notes, "remember that ..." from the chat, and notes the chat saved from what the
 * trader stated), and, read-only, the records the agent also reads: their own rules, preferences
 * in settings, plans on open positions, playbooks, watches and their reasons for closing. Notes can
 * be added, edited and removed here; derived records are changed where they live.
 *
 * Notes live in user_memory. The chat reads them through its get_user_memory tool on every message,
 * so a removed note is no longer used from the next message on.
 */
import { z } from '@hono/zod-openapi';
import type { Db } from '../db/index.js';
import { iso } from '../db/index.js';
import { OrderRejectedError } from '../perps/types.js';
import { factMoney } from './chat-facts.js';
import { fmtLev } from './insights.js';
import { loadSettings } from './settings.js';
import { describeInvalidation } from './templates.js';

export const NOTE_MAX = 280;
export const NOTES_MAX = 50;
/** Notes the chat is given on each message, newest first. */
export const NOTES_IN_PROMPT = 20;

export type NoteSource = 'you' | 'remember' | 'chat';
const SOURCE_TEXT: Record<NoteSource, string> = {
  you: 'Added by you',
  remember: 'You asked in chat',
  chat: 'Saved from a chat',
};

export const MemoryItemSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    source: z.string().openapi({ description: 'Where it comes from, in words: "Added by you", "You asked in chat", "Saved from a chat", "Settings", "Your plan", "Playbooks", "Watches", "When you closed"' }),
    at: z.string().nullable(),
    editable: z.boolean(),
    removable: z.boolean(),
  })
  .openapi('MemoryItem');
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const MemorySchema = z
  .object({
    as_of: z.string(),
    groups: z.array(
      z
        .object({
          key: z.enum(['notes', 'rules', 'plans', 'playbooks', 'watches', 'preferences', 'close_reasons']),
          title: z.string(),
          items: z.array(MemoryItemSchema),
        })
        .openapi('MemoryGroup'),
    ),
  })
  .openapi('AgentMemory');
export type Memory = z.infer<typeof MemorySchema>;
type Group = Memory['groups'][number];

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const sideWord = (s: string) => (s === 'short' ? 'short' : 'long');

/** A note as written: one line, at most NOTE_MAX characters, first letter capitalised. */
export function cleanNote(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX).trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

/** Never kept: anything that looks like a secret, key or seed phrase. */
export function looksSecret(text: string): boolean {
  return /\b(seed phrase|mnemonic|private key|secret key|password|passphrase|api key|recovery phrase)\b/i.test(text) || /\b[1-9A-HJ-NP-Za-km-z]{40,}\b/.test(text);
}

/** "remember that I only trade majors" -> "I only trade majors"; null when the message is not that. */
export function rememberRequest(message: string): string | null {
  const m = message.trim().match(/^(?:please\s+|hey\s+sine,?\s+|sine,?\s+)?(?:remember|keep in mind|note|don'?t forget)(?:\s+that)?[:,]?\s+(.{3,})$/i);
  if (!m) return null;
  const t = m[1]!.replace(/[.!\s]+$/, '').trim();
  return t.length >= 3 ? t : null;
}

const noteItem = (r: { id: string; value: string; source: string; updated_at: unknown }): MemoryItem => ({
  id: String(r.id),
  text: String(r.value),
  source: SOURCE_TEXT[(r.source as NoteSource) ?? 'chat'] ?? SOURCE_TEXT.chat,
  at: iso(r.updated_at),
  editable: true,
  removable: true,
});

export class MemoryService {
  constructor(private readonly deps: { db: Db; now: () => Date }) {}

  async list(userId: string): Promise<Memory> {
    const db = this.deps.db.asUser(userId);
    const groups: Group[] = [];
    const notes = await db.query<{ id: string; value: string; source: string; updated_at: unknown }>(
      `select id, value, source, updated_at from user_memory where user_id = $1 order by updated_at desc limit $2`,
      [userId, NOTES_MAX],
    );
    groups.push({ key: 'notes', title: 'Notes', items: notes.rows.map(noteItem) });

    const s = await loadSettings(db, userId);
    const at = s.updated_at;
    const ro = (id: string, text: string, source: string, when: string | null): MemoryItem => ({ id, text, source, at: when, editable: false, removable: false });
    const rules: MemoryItem[] = [];
    if (s.rules.max_leverage !== null) rules.push(ro('rule:max_leverage', `Maximum leverage ${fmtLev(s.rules.max_leverage)}`, 'Settings', at));
    if (s.rules.max_margin_usd !== null) rules.push(ro('rule:max_margin_usd', `Maximum margin per trade ${factMoney(s.rules.max_margin_usd)}`, 'Settings', at));
    if (s.rules.max_daily_loss_usd !== null) rules.push(ro('rule:max_daily_loss_usd', `Daily loss limit ${factMoney(s.rules.max_daily_loss_usd)}`, 'Settings', at));
    if (rules.length) groups.push({ key: 'rules', title: 'Your rules', items: rules });

    const plans = await db.query<{ position_id: string; market: string; side: string; reasoning: string; updated_at: unknown; thesis_id: string }>(
      `select t.id as thesis_id, t.position_id, p.market, p.side, t.reasoning, t.updated_at from theses t join positions p on p.id = t.position_id
       where p.user_id = $1 and p.status = 'open' order by t.updated_at desc limit 20`,
      [userId],
    );
    if (plans.rows.length) {
      const items: MemoryItem[] = [];
      for (const r of plans.rows) {
        const inv = await db.query<{ type: string; params: Record<string, unknown>; status: string }>(`select type, params, status from invalidations where thesis_id = $1 order by created_at`, [r.thesis_id]);
        const lines = inv.rows.map((i) => describeInvalidation(i, r.market));
        const words = clip(r.reasoning.replace(/\s+/g, ' ').trim(), 160);
        items.push(ro(`plan:${r.position_id}`, `${r.market} ${sideWord(r.side)}: "${words}"${lines.length ? ` Wrong if: ${clip(lines.join('; '), 120)}.` : ''}`, 'Your plan', iso(r.updated_at)));
      }
      groups.push({ key: 'plans', title: 'Plans on open positions', items });
    }

    const pbs = await db.query<{ id: string; name: string; entry: string; updated_at: unknown }>(
      `select id, name, entry, updated_at from playbooks where user_id = $1 and not archived order by updated_at desc limit 20`,
      [userId],
    );
    if (pbs.rows.length) {
      groups.push({ key: 'playbooks', title: 'Playbooks', items: pbs.rows.map((r) => ro(`playbook:${r.id}`, r.entry.trim() ? `${r.name}: ${clip(r.entry.trim(), 160)}` : r.name, 'Playbooks', iso(r.updated_at))) });
    }

    const ws = await db.query<{ id: string; summary: string; paused: boolean; created_at: unknown }>(
      `select id, summary, paused, created_at from watches where user_id = $1 order by created_at desc limit 20`,
      [userId],
    );
    if (ws.rows.length) {
      groups.push({ key: 'watches', title: 'Watches', items: ws.rows.map((r) => ro(`watch:${r.id}`, `${r.summary}${r.paused ? ' (paused)' : ''}`, 'Watches', iso(r.created_at))) });
    }

    const prefs: MemoryItem[] = [];
    if (!s.agent_enabled) prefs.push(ro('pref:agent_enabled', 'The agent is switched off', 'Settings', at));
    if (s.hide_pnl !== 'show') prefs.push(ro('pref:hide_pnl', s.hide_pnl === 'all' ? 'Profit, loss and account value hidden' : 'Profit and loss hidden on positions', 'Settings', at));
    const liq = s.triggers.liq_distance;
    prefs.push(ro('pref:liq_alerts', liq.enabled ? `Liquidation alerts at ${liq.warn_pct}% and ${liq.critical_pct}%` : 'Liquidation alerts off', 'Settings', at));
    if (s.quiet_hours) prefs.push(ro('pref:quiet_hours', `Quiet hours ${s.quiet_hours.start} to ${s.quiet_hours.end}`, 'Settings', at));
    prefs.push(ro('pref:recap', s.digest_cadence === 'off' ? 'No recap' : `Recap ${s.digest_cadence}`, 'Settings', at));
    groups.push({ key: 'preferences', title: 'Settings the agent follows', items: prefs });

    const closes = await db.query<{ id: string; market: string; side: string; close_note: string; closed_at: unknown }>(
      `select id, market, side, close_note, closed_at from positions where user_id = $1 and status <> 'open' and close_note is not null and close_note <> '' order by closed_at desc nulls last limit 10`,
      [userId],
    );
    if (closes.rows.length) {
      groups.push({ key: 'close_reasons', title: 'Why you closed', items: closes.rows.map((r) => ro(`close:${r.id}`, `${r.market} ${sideWord(r.side)}: ${r.close_note}`, 'When you closed', iso(r.closed_at))) });
    }
    return { as_of: this.deps.now().toISOString(), groups };
  }

  /** Keep a note. source: 'you' (the app) or 'remember' (chat). */
  async add(userId: string, raw: string, source: NoteSource = 'you'): Promise<MemoryItem> {
    const text = cleanNote(raw);
    if (!text) throw new OrderRejectedError('invalid_request', 'text: must not be blank');
    if (looksSecret(text)) throw new OrderRejectedError('not_kept', 'sine does not keep keys, passwords or seed phrases.');
    const db = this.deps.db.asUser(userId);
    const n = await db.query<{ n: unknown }>(`select count(*) as n from user_memory where user_id = $1`, [userId]);
    if (Number(n.rows[0]?.n ?? 0) >= NOTES_MAX) throw new OrderRejectedError('too_many_notes', `At most ${NOTES_MAX} notes. Remove one first.`);
    const now = this.deps.now().toISOString();
    const { rows } = await db.query<{ id: string; value: string; source: string; updated_at: unknown }>(
      `insert into user_memory (user_id, key, value, source, created_at, updated_at) values ($1, 'note:' || gen_random_uuid()::text, $2, $3, $4, $4)
       returning id, value, source, updated_at`,
      [userId, text, source, now],
    );
    return noteItem(rows[0]!);
  }

  async update(userId: string, id: string, raw: string): Promise<MemoryItem> {
    if (!isUuid(id)) throw this.readOnly(id);
    const text = cleanNote(raw);
    if (!text) throw new OrderRejectedError('invalid_request', 'text: must not be blank');
    if (looksSecret(text)) throw new OrderRejectedError('not_kept', 'sine does not keep keys, passwords or seed phrases.');
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<{ id: string; value: string; source: string; updated_at: unknown }>(
        `update user_memory set value = $3, updated_at = $4 where id = $1 and user_id = $2 returning id, value, source, updated_at`,
        [id, userId, text, this.deps.now().toISOString()],
      );
    if (!rows[0]) throw new OrderRejectedError('not_found', 'Note not found');
    return noteItem(rows[0]);
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!isUuid(id)) throw this.readOnly(id);
    const { rows } = await this.deps.db.asUser(userId).query(`delete from user_memory where id = $1 and user_id = $2 returning id`, [id, userId]);
    if (!rows.length) throw new OrderRejectedError('not_found', 'Note not found');
  }

  private readOnly(id: string): OrderRejectedError {
    const where: Record<string, string> = {
      rule: 'Change your rules in Settings.',
      pref: 'Change it in Settings.',
      plan: "Change the plan from the position's screen.",
      playbook: 'Change it in Playbooks.',
      watch: 'Pause or remove it in Watches.',
      close: "It is part of the trade's record.",
    };
    const hint = where[id.split(':')[0] ?? ''];
    return hint ? new OrderRejectedError('read_only', `This comes from your records, not a note. ${hint}`) : new OrderRejectedError('not_found', 'Note not found');
  }
}
