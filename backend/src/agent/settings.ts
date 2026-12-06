/**
 * Per-user settings. Every agent feature has an off switch here, and every trigger threshold
 * is a per-user setting with the brief's defaults. Overrides are stored in
 * settings.trigger_thresholds; the defaults live in code so they can change without a migration.
 */
import { z } from '@hono/zod-openapi';
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';

export const TRIGGER_DEFAULTS = {
  invalidation_hit: { enabled: true },
  liq_distance: { enabled: true, warn_pct: 15, critical_pct: 7, rearm_buffer_pct: 2 },
  funding_extreme: { enabled: true, percentile: 90, cooldown_hours: 8 },
  oi_shift: { enabled: true, change_1h_pct: 5, cooldown_hours: 4 },
  horizon_reached: { enabled: true },
  abnormal_move: { enabled: true, sigma: 2, cooldown_hours: 24 },
  normal_move: { enabled: true, min_sigma: 1, cooldown_hours: 24 },
  close_in_drawdown: { enabled: true, min_loss_pct: 1 },
  overtrading: { enabled: true, window_hours: 24, min_trades: 6, baseline_days: 14, baseline_multiple: 3, cooldown_hours: 24 },
} as const;

const pct = z.number().min(0).max(100);
const hours = z.number().min(0).max(24 * 30);

export const TriggerSettingsSchema = z
  .object({
    invalidation_hit: z.object({ enabled: z.boolean() }),
    liq_distance: z.object({
      enabled: z.boolean(),
      warn_pct: pct.openapi({ description: 'First alert when price is within this percent of liquidation' }),
      critical_pct: pct.openapi({ description: 'Second alert when within this percent' }),
      rearm_buffer_pct: pct.openapi({ description: 'A level re-arms once distance is this much above it again' }),
    }),
    funding_extreme: z.object({
      enabled: z.boolean(),
      percentile: pct.openapi({ description: 'Fires when funding is at or above this percentile of its own ~30-day history' }),
      cooldown_hours: hours,
    }),
    oi_shift: z.object({
      enabled: z.boolean(),
      change_1h_pct: z.number().min(0).openapi({ description: 'Fires when open interest changes at least this much in 1 hour' }),
      cooldown_hours: hours,
    }),
    horizon_reached: z.object({ enabled: z.boolean() }),
    abnormal_move: z.object({
      enabled: z.boolean(),
      sigma: z.number().min(0).openapi({ description: '24h move size, in standard deviations of daily moves, that counts as abnormal' }),
      cooldown_hours: hours,
    }),
    normal_move: z.object({
      enabled: z.boolean(),
      min_sigma: z.number().min(0).openapi({ description: 'Moves at least this large (but below abnormal) are logged. Never notifies.' }),
      cooldown_hours: hours,
    }),
    close_in_drawdown: z.object({
      enabled: z.boolean(),
      min_loss_pct: pct.openapi({ description: 'Only a loss of at least this percent of collateral counts as drawdown' }),
    }),
    overtrading: z.object({
      enabled: z.boolean(),
      window_hours: hours,
      min_trades: z.number().int().min(1),
      baseline_days: z.number().int().min(1).max(90),
      baseline_multiple: z.number().min(1),
      cooldown_hours: hours,
    }),
  })
  .openapi('TriggerSettings');

export const QuietHoursSchema = z
  .object({
    start: z.string().regex(/^\d{2}:\d{2}$/).openapi({ example: '22:00' }),
    end: z.string().regex(/^\d{2}:\d{2}$/).openapi({ example: '07:00' }),
    tz: z.string().openapi({ example: 'Europe/London', description: 'IANA time zone' }),
  })
  .openapi('QuietHours');

const ruleNum = z.number().positive().nullable();

export const TradingRulesSchema = z
  .object({
    max_leverage: ruleNum.openapi({ description: 'Highest leverage you allow yourself; null for none' }),
    max_margin_usd: ruleNum.openapi({ description: 'Most margin you put on one order, USD; null for none' }),
    max_daily_loss_usd: ruleNum.openapi({ description: 'Most you allow yourself to lose in 24 hours, USD; null for none' }),
  })
  .openapi('TradingRules', { description: 'Your own rules. The order preview reminds you when an order would cross one; nothing is ever blocked.' });
export type TradingRules = z.infer<typeof TradingRulesSchema>;

export const defaultRules = (): TradingRules => ({ max_leverage: null, max_margin_usd: null, max_daily_loss_usd: null });

/** Stored rules onto the defaults, ignoring unknown keys and anything that is not a positive number. */
export function mergeRules(stored: unknown): TradingRules {
  const out = defaultRules();
  if (stored && typeof stored === 'object') {
    for (const k of Object.keys(out) as Array<keyof TradingRules>) {
      const v = (stored as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
  }
  return out;
}

export const SettingsSchema = z
  .object({
    agent_enabled: z.boolean().openapi({ description: 'Master switch: off means the agent evaluates nothing for you' }),
    checkins_enabled: z.boolean().openapi({ description: 'Close check-ins (close_in_drawdown)' }),
    notify_level: z.enum(['all', 'important', 'critical']).openapi({
      description: 'all: low and up; important: medium and up; critical: high only. High severity always notifies.',
    }),
    quiet_hours: QuietHoursSchema.nullable().openapi({ description: 'No medium or low notifications in this window. High severity ignores it.' }),
    max_leverage_nudge: z.number().nullable(),
    hide_pnl: z.enum(['show', 'positions', 'all']),
    digest_cadence: z.enum(['daily', 'weekly', 'off']),
    triggers: TriggerSettingsSchema,
    rules: TradingRulesSchema,
    updated_at: z.string().nullable(),
  })
  .openapi('Settings');

export type TriggerSettings = z.infer<typeof TriggerSettingsSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type QuietHours = z.infer<typeof QuietHoursSchema>;

const deep = <T>(x: T): T => JSON.parse(JSON.stringify(x));

export function defaultTriggerSettings(): TriggerSettings {
  return deep(TRIGGER_DEFAULTS) as unknown as TriggerSettings;
}

/** Merge stored overrides onto the defaults, ignoring unknown keys. */
export function mergeTriggerSettings(overrides: unknown): TriggerSettings {
  const out = defaultTriggerSettings() as unknown as Record<string, Record<string, unknown>>;
  if (overrides && typeof overrides === 'object') {
    for (const [kind, vals] of Object.entries(overrides as Record<string, unknown>)) {
      if (!out[kind] || !vals || typeof vals !== 'object') continue;
      for (const [k, v] of Object.entries(vals as Record<string, unknown>)) {
        if (k in out[kind]! && typeof v === typeof out[kind]![k]) out[kind]![k] = v;
      }
    }
  }
  return out as unknown as TriggerSettings;
}

export function defaultSettings(): Settings {
  return {
    agent_enabled: true,
    checkins_enabled: true,
    notify_level: 'important',
    quiet_hours: null,
    max_leverage_nudge: null,
    hide_pnl: 'show',
    digest_cadence: 'daily',
    triggers: defaultTriggerSettings(),
    rules: defaultRules(),
    updated_at: null,
  };
}

export async function ensureSettings(db: Db, userId: string) {
  await db.query(`insert into settings (user_id) values ($1) on conflict (user_id) do nothing`, [userId]);
}

export async function loadSettings(db: Db, userId: string): Promise<Settings> {
  const { rows } = await db.query<Record<string, unknown>>(`select * from settings where user_id = $1`, [userId]);
  const r = rows[0];
  if (!r) return defaultSettings();
  return {
    agent_enabled: Boolean(r.agent_enabled),
    checkins_enabled: Boolean(r.checkins_enabled),
    notify_level: r.notify_level as Settings['notify_level'],
    quiet_hours: (r.quiet_hours as QuietHours | null) ?? null,
    max_leverage_nudge: nn(r.max_leverage_nudge),
    hide_pnl: r.hide_pnl as Settings['hide_pnl'],
    digest_cadence: r.digest_cadence as Settings['digest_cadence'],
    triggers: mergeTriggerSettings(r.trigger_thresholds),
    rules: mergeRules(r.rules),
    updated_at: iso(r.updated_at),
  };
}

/** Partial update body for PUT /settings: any subset, triggers merged per kind. */
export const SettingsUpdateSchema = z
  .object({
    agent_enabled: z.boolean(),
    checkins_enabled: z.boolean(),
    notify_level: z.enum(['all', 'important', 'critical']),
    quiet_hours: QuietHoursSchema.nullable(),
    max_leverage_nudge: z.number().positive().nullable(),
    hide_pnl: z.enum(['show', 'positions', 'all']),
    digest_cadence: z.enum(['daily', 'weekly', 'off']),
    triggers: z
      .object({
        invalidation_hit: TriggerSettingsSchema.shape.invalidation_hit.partial(),
        liq_distance: TriggerSettingsSchema.shape.liq_distance.partial(),
        funding_extreme: TriggerSettingsSchema.shape.funding_extreme.partial(),
        oi_shift: TriggerSettingsSchema.shape.oi_shift.partial(),
        horizon_reached: TriggerSettingsSchema.shape.horizon_reached.partial(),
        abnormal_move: TriggerSettingsSchema.shape.abnormal_move.partial(),
        normal_move: TriggerSettingsSchema.shape.normal_move.partial(),
        close_in_drawdown: TriggerSettingsSchema.shape.close_in_drawdown.partial(),
        overtrading: TriggerSettingsSchema.shape.overtrading.partial(),
      })
      .partial(),
    rules: TradingRulesSchema.partial().openapi({ description: 'Any subset; null removes a rule' }),
  })
  .partial()
  .openapi('SettingsUpdate');

export type SettingsUpdate = z.infer<typeof SettingsUpdateSchema>;

export class InvalidSettingsError extends Error {}

export async function updateSettings(db: Db, userId: string, patch: SettingsUpdate, now: Date): Promise<Settings> {
  if (patch.quiet_hours) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: patch.quiet_hours.tz });
    } catch {
      throw new InvalidSettingsError(`Unknown time zone "${patch.quiet_hours.tz}"`);
    }
  }
  return db.transaction(async (tx) => {
    await ensureSettings(tx, userId);
    const cur = await loadSettings(tx, userId);
    const triggers = mergeTriggerSettings(cur.triggers) as unknown as Record<string, Record<string, unknown>>;
    for (const [kind, vals] of Object.entries(patch.triggers ?? {})) {
      if (triggers[kind] && vals) Object.assign(triggers[kind]!, vals);
    }
    const t = triggers as unknown as TriggerSettings;
    if (t.liq_distance.critical_pct > t.liq_distance.warn_pct) {
      throw new InvalidSettingsError('liq_distance.critical_pct must be at most warn_pct');
    }
    const rules = { ...cur.rules, ...(patch.rules ?? {}) };
    const next = { ...cur, ...patch, triggers: t, rules };
    await tx.query(
      `update settings set agent_enabled = $2, checkins_enabled = $3, notify_level = $4, quiet_hours = $5,
         max_leverage_nudge = $6, hide_pnl = $7, digest_cadence = $8, trigger_thresholds = $9, updated_at = $10, rules = $11
       where user_id = $1`,
      [
        userId,
        next.agent_enabled,
        next.checkins_enabled,
        next.notify_level,
        next.quiet_hours ? JSON.stringify(next.quiet_hours) : null,
        next.max_leverage_nudge,
        next.hide_pnl,
        next.digest_cadence,
        JSON.stringify(t),
        now.toISOString(),
        JSON.stringify(rules),
      ],
    );
    return loadSettings(tx, userId);
  });
}

/** Minutes since local midnight in a time zone. */
function localMinutes(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** True when `at` falls inside the quiet window (which may wrap past midnight). */
export function inQuietHours(q: QuietHours | null, at: Date): boolean {
  if (!q) return false;
  const now = localMinutes(at, q.tz);
  const s = toMin(q.start);
  const e = toMin(q.end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}
