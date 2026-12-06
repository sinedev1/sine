/**
 * Recap digests. On the user's cadence (daily or weekly; off means none) and on demand.
 * Each covers what changed for their positions, the thesis status of each open position,
 * anything that needs attention, and a single portfolio-level result for the period.
 *
 * Scheduled digests are always written from the template (no LLM on a timer). An on-demand
 * digest may be written by the small fast model; the template is the fallback.
 *
 * Stored unmasked; hide_pnl is applied when read (?reveal=true shows the numbers).
 */
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';
import type { MarketFeed } from '../perps/feed.js';
import type { PaperAdapter } from '../perps/paper/adapter.js';
import { checkAdvice } from './guard.js';
import type { Llm } from './llm.js';
import { loadSettings, type Settings } from './settings.js';
import { fmtAbsPct, fmtPct, quoteThesis } from './templates.js';
import { loadThesis } from './thesis.js';
import { planScore, type PlanScore } from './portfolio.js';
import { factMoney } from './chat-facts.js';
import { TradeRecordService } from '../record/service.js';
import { buildReflection, type Reflection } from './reflection.js';

export const DIGEST_SYSTEM = `You are sine's market agent writing a short recap for a perp trader. The trader makes every decision; you only inform.

Rules:
- Plain text, at most six short sentences. No greeting, no markdown, no emoji.
- Cover, in this order: the single portfolio result for the period (if given), what changed for their positions, the status of each thesis against its own invalidation conditions, and anything that needs attention (risk first).
- Use only the facts given. Information only: never tell them to buy, sell, close, hold, add or wait; never write "should", "consider", "recommend" or "suggest"; no predictions.
- If numbers are marked hidden, do not state any money or P&L figure. Risk (distance to liquidation) is always stated.
- Calm, specific, brief, not preachy.`;

const PERIOD_MS = { daily: 86400_000, weekly: 7 * 86400_000 } as const;

export interface DigestData {
  period: { start: string; end: string; cadence: string };
  portfolio: { equity_start_usd: number | null; equity_end_usd: number | null; result_usd: number | null; result_pct: number | null };
  activity: { opened: number; closed: number; liquidated: number; alerts: number };
  positions: Array<{
    position_id: string;
    market: string;
    side: string;
    group: 'active' | 'long_term';
    move_since_entry_pct: number | null;
    liquidation_distance_pct: number | null;
    thesis: { recorded: boolean; in_your_words: string | null; status: 'intact' | 'invalidation_hit' | 'horizon_reached' | 'no_conditions' | 'no_thesis'; conditions: number; hit: number };
  }>;
  attention: string[];
  /** Kept to plan over the last 30 days (absent on recaps written before it existed). */
  plan_score?: PlanScore;
  /** Closed trades of the period from the trade record, practice and live (absent on older recaps). */
  results?: { closed: number; net_usd: number | null; estimated: number; unknown: number };
  /** The reflection over the trades closed in the period (absent on older recaps; null when nothing true can be said). */
  reflection?: Reflection | null;
}

export interface DigestDto {
  id: string;
  cadence: string;
  period_start: string;
  period_end: string;
  body: string;
  generator: 'llm' | 'template';
  model: string | null;
  hidden: boolean;
  data: DigestData;
  /** Counts, result, costs, a cumulative curve and three template sentences; null when nothing true can be said. */
  reflection: Reflection | null;
  created_at: string;
}

export interface DigestDeps {
  db: Db;
  paper: PaperAdapter;
  feed: MarketFeed;
  llm: Llm;
  now: () => Date;
  logger?: (m: string) => void;
  /** The trade record (closed results of both accounts). */
  record?: TradeRecordService;
}

export class DigestService {
  constructor(private readonly deps: DigestDeps) {}

  private async lastDigest(db: Db, userId: string) {
    const { rows } = await db.query<Record<string, unknown>>(`select * from digests where user_id = $1 order by period_end desc limit 1`, [userId]);
    return rows[0] ?? null;
  }

  /** Build the digest data for a period (plain reads, no LLM). */
  async collect(userId: string, start: Date, end: Date, cadence: string): Promise<DigestData> {
    const db = this.deps.db.asUser(userId);
    const settings = await loadSettings(db, userId);
    const account = await this.deps.paper.accountFor(userId);
    const last = await this.lastDigest(db, userId);
    const lastEquity = last ? nn((last.data as DigestData).portfolio?.equity_end_usd) : null;
    const { rows: userRow } = await db.query<{ created_at: unknown }>(`select created_at from users where id = $1`, [userId]);
    const createdInPeriod = userRow[0] ? new Date(iso(userRow[0].created_at)!).getTime() >= start.getTime() : false;
    const equityStart = lastEquity ?? (createdInPeriod ? account.startingBalanceUsd : null);
    const equityEnd = account.collateralUsd;

    const s = start.toISOString();
    const e = end.toISOString();
    const counts = await db.query<Record<string, unknown>>(
      `select
         count(*) filter (where opened_at >= $2 and opened_at < $3) as opened,
         count(*) filter (where closed_at >= $2 and closed_at < $3 and status = 'closed') as closed,
         count(*) filter (where closed_at >= $2 and closed_at < $3 and status = 'liquidated') as liquidated
       from positions where user_id = $1`,
      [userId, s, e],
    );
    const alerts = await db.query<{ n: unknown }>(`select count(*) as n from agent_messages where user_id = $1 and kind <> 'close_checkin' and created_at >= $2 and created_at < $3`, [userId, s, e]);

    const open = await this.deps.paper.listPositions(userId, 'open');
    const positions: DigestData['positions'] = [];
    const attention: string[] = [];
    const { rows: classes } = await db.query<{ id: string; horizon_class: string | null }>(`select id, horizon_class from positions where user_id = $1 and closed_at is null`, [userId]);
    const cls = new Map(classes.map((c) => [c.id, c.horizon_class]));
    for (const p of open) {
      const t = await loadThesis(db, p.id);
      const hit = t?.invalidations.filter((i) => i.status === 'hit').length ?? 0;
      const checkable = t?.invalidations.filter((i) => i.type !== 'custom_text').length ?? 0;
      const horizonReached = t?.horizon_ends_at ? end.getTime() >= new Date(t.horizon_ends_at).getTime() : false;
      const status = !t ? 'no_thesis' : hit ? 'invalidation_hit' : horizonReached ? 'horizon_reached' : checkable ? 'intact' : 'no_conditions';
      const move = p.markPrice !== null ? ((p.markPrice - p.entryPrice) / p.entryPrice) * 100 : null;
      positions.push({
        position_id: p.id,
        market: p.market,
        side: p.side,
        group: cls.get(p.id) === 'long' ? 'long_term' : 'active',
        move_since_entry_pct: move === null ? null : Number(move.toFixed(3)),
        liquidation_distance_pct: p.liqDistancePct ?? null,
        thesis: { recorded: Boolean(t), in_your_words: t?.reasoning ?? null, status, conditions: t?.invalidations.length ?? 0, hit },
      });
      if (p.liqDistancePct !== null && p.liqDistancePct !== undefined && p.liqDistancePct <= settings.triggers.liq_distance.warn_pct) {
        attention.push(`${p.market} ${p.side} is ${fmtAbsPct(p.liqDistancePct)} from liquidation.`);
      }
      if (hit) attention.push(`${p.market} ${p.side}: ${hit} of your invalidation conditions ${hit === 1 ? 'has' : 'have'} been hit.`);
      if (horizonReached && !hit) attention.push(`${p.market} ${p.side}: the horizon you set has ended.`);
    }
    const highs = await db.query<{ kind: string }>(
      `select kind from triggers where user_id = $1 and severity = 'high' and fired_at >= $2 and fired_at < $3 and kind = 'liquidated'`,
      [userId, s, e],
    );
    if (highs.rows.length) attention.unshift(`${highs.rows.length} position${highs.rows.length === 1 ? ' was' : 's were'} liquidated this period.`);

    // Results of trades closed in the period, live and practice, from the trade record.
    const record = this.deps.record ?? new TradeRecordService({ db: this.deps.db, now: this.deps.now });
    const closedIn = (await record.closed(userId, { days: Math.ceil((end.getTime() - start.getTime()) / 86400_000) + 1 })).filter(
      (t) => new Date(t.closed_at).getTime() >= start.getTime() && new Date(t.closed_at).getTime() < end.getTime(),
    );
    const knownResults = closedIn.filter((t) => t.realized_pnl_usd !== null);
    const results = {
      closed: closedIn.length,
      net_usd: knownResults.length ? Number(knownResults.reduce((sum, t) => sum + t.realized_pnl_usd!, 0).toFixed(2)) : null,
      estimated: closedIn.filter((t) => t.result_quality === 'estimate').length,
      unknown: closedIn.filter((t) => t.realized_pnl_usd === null).length,
    };

    return {
      period: { start: s, end: e, cadence },
      portfolio: {
        equity_start_usd: equityStart,
        equity_end_usd: equityEnd,
        result_usd: equityStart !== null ? Number((equityEnd - equityStart).toFixed(2)) : null,
        result_pct: equityStart ? Number((((equityEnd - equityStart) / equityStart) * 100).toFixed(3)) : null,
      },
      activity: {
        opened: Number(counts.rows[0]?.opened ?? 0),
        closed: Number(counts.rows[0]?.closed ?? 0),
        liquidated: Number(counts.rows[0]?.liquidated ?? 0),
        alerts: Number(alerts.rows[0]?.n ?? 0),
      },
      positions,
      attention,
      plan_score: await planScore(db, userId, end),
      results,
      reflection: buildReflection({
        trades: closedIn.map((t) => ({
          market: t.market,
          side: t.side,
          closed_at: t.closed_at,
          leverage: t.max_leverage ?? t.leverage,
          margin_usd: t.margin_usd,
          realized_pnl_usd: t.realized_pnl_usd,
          fees_usd: t.fees_usd,
          funding_usd: t.funding_usd,
          had_plan: t.had_plan,
        })),
        rules: settings.rules,
        start,
        end,
      }),
    };
  }

  /** Generate and store one digest. useLlm only for user requests (POST /digests). */
  async generate(userId: string, cadence: 'daily' | 'weekly' | 'on_demand', opts: { useLlm?: boolean } = {}): Promise<DigestDto> {
    const db = this.deps.db.asUser(userId);
    const end = this.deps.now();
    const last = await this.lastDigest(db, userId);
    const span = cadence === 'weekly' ? PERIOD_MS.weekly : PERIOD_MS.daily;
    const start = last && cadence === 'on_demand' ? new Date(iso(last.period_end)!) : new Date(end.getTime() - span);
    const data = await this.collect(userId, start, end, cadence);
    const settings = await loadSettings(db, userId);
    const template = digestTemplate(data, settings.hide_pnl === 'all');
    let body = template;
    let generator: 'llm' | 'template' = 'template';
    let model: string | null = null;
    let llmEvidence: unknown = null;
    if (opts.useLlm && this.deps.llm.mode !== 'off') {
      const hidden = settings.hide_pnl === 'all';
      const facts = hidden ? { ...data, portfolio: { hidden: true } } : data;
      const res = await this.deps.llm.complete({
        purpose: 'digest',
        tier: 'fast',
        system: DIGEST_SYSTEM,
        user: `Recap facts (JSON):\n${JSON.stringify(facts)}\n\nA plain factual draft, for reference:\n${template}\n\nWrite the recap now.`,
        maxTokens: 600,
        timeoutMs: 12_000,
        fixtureKey: 'digest',
        userId,
      });
      if (res) {
        const g = checkAdvice(res.text, data.positions.map((p) => p.thesis.in_your_words ?? '').filter(Boolean));
        llmEvidence = { model: res.model, source: res.source, usage: res.usage, guard: g.violations };
        if (g.ok) {
          body = res.text;
          generator = 'llm';
          model = res.model;
        }
      }
    }
    const { rows } = await db.query<Record<string, unknown>>(
      `insert into digests (user_id, cadence, period_start, period_end, body, data, generator, model, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $4) returning *`,
      [userId, cadence, data.period.start, data.period.end, body, JSON.stringify({ ...data, template_body: template, llm: llmEvidence }), generator, model],
    );
    return digestDto(rows[0]!, settings, false);
  }

  /** Scheduler: generate due digests for users on a daily or weekly cadence (template only). */
  async runDue(): Promise<number> {
    const now = this.deps.now();
    const { rows } = await this.deps.db.query<{ user_id: string; digest_cadence: 'daily' | 'weekly'; last_end: unknown }>(
      `select s.user_id, s.digest_cadence, (select max(period_end) from digests d where d.user_id = s.user_id and d.cadence <> 'on_demand') as last_end
       from settings s where s.digest_cadence in ('daily', 'weekly') and s.agent_enabled`,
    );
    let n = 0;
    for (const r of rows) {
      const span = PERIOD_MS[r.digest_cadence];
      const last = r.last_end ? new Date(iso(r.last_end)!).getTime() : null;
      if (last !== null && now.getTime() - last < span) continue;
      // First digest only once the user has some history (a position).
      if (last === null) {
        const { rows: any } = await this.deps.db.query(`select 1 from positions where user_id = $1 limit 1`, [r.user_id]);
        if (!any.length) continue;
      }
      await this.generate(r.user_id, r.digest_cadence);
      n++;
    }
    return n;
  }

  async list(userId: string, limit: number, reveal: boolean): Promise<DigestDto[]> {
    const db = this.deps.db.asUser(userId);
    const settings = await loadSettings(db, userId);
    const { rows } = await db.query<Record<string, unknown>>(`select * from digests where user_id = $1 order by created_at desc limit $2`, [userId, limit]);
    return rows.map((r) => digestDto(r, settings, reveal));
  }
}

export function digestDto(r: Record<string, unknown>, settings: Settings, reveal: boolean): DigestDto {
  const raw = r.data as DigestData & { template_body?: string; llm?: unknown };
  const { template_body: _t, llm: _l, ...data } = raw;
  const hidden = !reveal && settings.hide_pnl === 'all';
  const masked: DigestData = hidden
    ? { ...data, portfolio: { equity_start_usd: null, equity_end_usd: null, result_usd: null, result_pct: null }, ...(data.results ? { results: { ...data.results, net_usd: null } } : {}) }
    : data;
  // A body written while numbers were shown is re-rendered from the template when they are hidden now.
  const body = hidden && !/Numbers are hidden/.test(String(r.body)) ? digestTemplate(data, true) : reveal && /Numbers are hidden/.test(String(r.body)) ? digestTemplate(data, false) : String(r.body);
  return {
    id: String(r.id),
    cadence: String(r.cadence),
    period_start: iso(r.period_start)!,
    period_end: iso(r.period_end)!,
    body,
    generator: (r.generator as 'llm' | 'template') ?? 'template',
    model: (r.model as string | null) ?? null,
    hidden,
    data: masked,
    reflection: !data.reflection ? null : hidden ? { ...data.reflection, net_usd: null, costs_usd: null, curve: [] } : data.reflection,
    created_at: iso(r.created_at)!,
  };
}

export function digestTemplate(d: DigestData, hidden: boolean): string {
  const span = new Date(d.period.end).getTime() - new Date(d.period.start).getTime();
  const label = span > 2 * 86400_000 ? 'Weekly recap' : 'Recap';
  const parts: string[] = [];
  if (hidden) parts.push(`${label}. Numbers are hidden; reveal them any time.`);
  else if (d.portfolio.result_pct !== null) parts.push(`${label}. Portfolio result for the period: ${fmtPct(d.portfolio.result_pct, 2)}.`);
  else parts.push(`${label}.`);
  const a = d.activity;
  const n = (k: number) => `${k} position${k === 1 ? '' : 's'}`;
  const act = [a.opened ? `opened ${n(a.opened)}` : null, a.closed ? `closed ${n(a.closed)}` : null, a.liquidated ? `had ${n(a.liquidated)} liquidated` : null].filter(Boolean);
  parts.push(act.length ? `You ${act.join(', ')}; the agent wrote ${a.alerts} alert${a.alerts === 1 ? '' : 's'}.` : `No trades this period; the agent wrote ${a.alerts} alert${a.alerts === 1 ? '' : 's'}.`);
  const active = d.positions.filter((p) => p.group === 'active');
  const longTerm = d.positions.filter((p) => p.group === 'long_term');
  for (const p of active.slice(0, 4)) {
    const q = quoteThesis(p.thesis.in_your_words, 60);
    const st =
      p.thesis.status === 'intact'
        ? `thesis intact, none of ${p.thesis.conditions} condition${p.thesis.conditions === 1 ? '' : 's'} hit`
        : p.thesis.status === 'invalidation_hit'
          ? 'an invalidation condition has been hit'
          : p.thesis.status === 'horizon_reached'
            ? 'the horizon you set has ended'
            : p.thesis.status === 'no_conditions'
              ? 'thesis recorded, no checkable conditions'
              : 'no thesis recorded';
    parts.push(`${p.market} ${p.side}: ${fmtPct(p.move_since_entry_pct)} since entry, ${st}${q ? ` ("${q}")` : ''}.`);
  }
  const res = d.results;
  if (res && res.closed && res.net_usd !== null && !hidden) {
    const of = `${res.closed} closed trade${res.closed === 1 ? '' : 's'}`;
    const basis = res.estimated ? ` (${res.estimated} estimated, before fees and funding)` : ' after fees and funding';
    parts.push(`Result of your ${of}: ${factMoney(res.net_usd, true)}${basis}.`);
  }
  if (d.plan_score?.sentence) parts.push(d.plan_score.sentence);
  if (longTerm.length) parts.push(`${longTerm.length} long-term position${longTerm.length === 1 ? '' : 's'}, reported as a group.`);
  parts.push(d.attention.length ? `Needs attention: ${d.attention.join(' ')}` : 'Nothing needs your attention.');
  return parts.join(' ');
}
