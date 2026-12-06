/**
 * Close check-in: GET /positions/:id/close/checkin.
 *
 * A compact card for a user about to close a position that is in drawdown with no invalidation
 * hit: their thesis in their own words, invalidation status, how common this size of move is for
 * the asset, and what has changed since entry. Advisory and dismissible; it is a separate call
 * from close/build and never delays, gates or changes the close.
 *
 * Speed: the card itself is plain code from stored data. The written message comes from the
 * stronger model only if it answers within the budget (default 1.8 s); otherwise the template is
 * returned at once and the model's answer, if it arrives later and passes the guard, replaces the
 * stored message for the next read. A recent check-in for the same position is reused rather than
 * calling the model again.
 */
import type { Db } from '../db/index.js';
import type { MarketService } from '../market/service.js';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import type { PaperAdapter, PaperPosition } from '../perps/paper/adapter.js';
import type { PhoenixAdapter } from '../perps/phoenix/adapter.js';
import type { Position } from '../perps/types.js';
import { toView } from './engine.js';
import { checkAdvice } from './guard.js';
import type { Llm, LlmResult } from './llm.js';
import { messageDto, type FeedMessage } from './messages.js';
import { loadSettings, type Settings } from './settings.js';
import { alertPhrases, describeInvalidation, fmtAbsPct, fmtDuration, fmtPct, fmtPrice, quoted, quoteThesis } from './templates.js';
import { invalidationHit } from './triggers.js';
import { loadThesis, type Thesis } from './thesis.js';
import { venueRows } from './venue.js';
import { historyStats, ToolSession, TOOL_DEFS } from './tools.js';

export const CHECKIN_SYSTEM = `You are sine's market agent. The trader has asked to close a position that is at a loss, and none of their own invalidation conditions has been hit. You write a short check-in they will see next to the close button. The close goes ahead whatever you write, and they can dismiss you in one tap.

Rules:
- Two to four sentences of plain text. No greeting, no markdown, no emoji.
- Remind them of their thesis in their own words (quote briefly in double quotes), say plainly that no invalidation condition is hit, say how common this size of move is for the asset, and what has changed since entry. Use only the facts given or tool results.
- Information only, never advice: do not tell them to close, keep, hold, wait or reconsider; never write "should", "consider", "recommend" or "suggest"; no predictions about price.
- No dollar amounts. Calm, specific, kind, never preachy.`;

const REUSE_MS = 15 * 60_000;

// The trader's one-tap reason for closing, shown in the debrief (stored on the positions row).
export { closeReason, saveCloseReason, CLOSE_REASON_MAX } from '../record/close-reason.js';

export interface CheckinDeps {
  db: Db;
  feed: MarketFeed;
  market: MarketService;
  paper: PaperAdapter;
  phoenix: PhoenixAdapter;
  llm: Llm;
  now: () => Date;
  logger?: (m: string) => void;
  /** How long GET waits for the model before answering with the template. */
  budgetMs?: number;
}

export interface CheckinResponse {
  position_id: string;
  adapter: string;
  show: boolean;
  reason: 'in_drawdown_no_invalidation' | 'not_in_drawdown' | 'invalidation_hit' | 'checkins_off' | 'position_not_open';
  dismissible: true;
  close_proceeds_regardless: true;
  message: FeedMessage | null;
  card: Record<string, unknown> | null;
  generated_in_ms: number;
}

type AnyPos = (PaperPosition | Position) & { status?: string };

export class CheckinService {
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly log: (m: string) => void;

  constructor(private readonly deps: CheckinDeps) {
    this.log = deps.logger ?? (() => {});
  }

  /** Wait for background model calls (tests, demo). */
  async drain() {
    while (this.inflight.size) await Promise.allSettled([...this.inflight.values()]);
  }

  async get(userId: string, wallet: string, positionId: string, adapter: 'paper' | 'phoenix', opts: { reveal?: boolean } = {}): Promise<CheckinResponse | null> {
    const started = Date.now();
    const db = this.deps.db.asUser(userId);
    const settings = await loadSettings(db, userId);
    const pos: AnyPos | null =
      adapter === 'paper'
        ? await this.deps.paper.getPosition(userId, positionId)
        : ((await this.deps.phoenix.getPositions(wallet)).find((p) => p.id === positionId) ?? null);
    if (!pos) return null;
    const base = { position_id: positionId, adapter, dismissible: true as const, close_proceeds_regardless: true as const };
    const done = (r: Omit<CheckinResponse, keyof typeof base | 'generated_in_ms'>): CheckinResponse => ({ ...base, ...r, generated_in_ms: Date.now() - started });

    if (!settings.agent_enabled || !settings.checkins_enabled || !settings.triggers.close_in_drawdown.enabled) {
      return done({ show: false, reason: 'checkins_off', message: null, card: null });
    }
    if (pos.status && pos.status !== 'open') return done({ show: false, reason: 'position_not_open', message: null, card: null });

    const point = await this.deps.feed.point(pos.market);
    const venueRow = adapter === 'paper' ? null : ((await venueRows(db, userId, [pos.id])).get(pos.id) ?? null);
    const thesis = adapter === 'paper' ? await loadThesis(db, pos.id) : venueRow ? await loadThesis(db, venueRow.id) : null;
    const session = new ToolSession({ db: this.deps.db, feed: this.deps.feed, market: this.deps.market, paper: this.deps.paper, now: this.deps.now }, userId);
    const card = await this.card(userId, pos, point, thesis, settings, session, Boolean(opts.reveal));

    const view = toView({ ...(pos as PaperPosition), markPrice: pos.markPrice ?? point.price });
    const lossPct = view.unrealizedPnlUsd !== null && view.collateralUsd ? (-view.unrealizedPnlUsd / view.collateralUsd) * 100 : 0;
    const invHit = (card.invalidation as { status: string }).status === 'hit';
    const inDrawdown = view.unrealizedPnlUsd !== null && view.unrealizedPnlUsd < 0 && lossPct >= settings.triggers.close_in_drawdown.min_loss_pct;
    if (invHit) return done({ show: false, reason: 'invalidation_hit', message: null, card });
    if (!inDrawdown) return done({ show: false, reason: 'not_in_drawdown', message: null, card });

    const template = checkinTemplate(pos.market, pos.side, card);
    const message = await this.message(userId, pos, adapter, card, template, thesis, session);
    return done({ show: true, reason: 'in_drawdown_no_invalidation', message, card });
  }

  private async card(userId: string, pos: AnyPos, point: MarketPoint, thesis: Thesis | null, settings: Settings, session: ToolSession, reveal: boolean) {
    const now = this.deps.now();
    const mark = pos.markPrice ?? point.price;
    const moveSince = ((mark - pos.entryPrice) / pos.entryPrice) * 100;
    const against = pos.side === 'long' ? moveSince : -moveSince;
    const stats = (await session.run('get_history_stats', { market: pos.market, move_pct: Number(moveSince.toFixed(2)) })) as Awaited<ReturnType<typeof historyStats>>;
    const view = toView({ ...(pos as PaperPosition), markPrice: mark });

    const conditions = (thesis?.invalidations ?? []).map((i) => {
      const live = i.status === 'active' && i.type !== 'custom_text' ? invalidationHit(i, view, point, now).hit : false;
      const status = i.status === 'hit' || live ? 'hit' : i.status;
      const distance = i.type === 'price_level' ? (Math.abs(mark - Number(i.params.price)) / mark) * 100 : null;
      return { type: i.type, description: describeInvalidation(i, pos.market), status, evaluated: i.type !== 'custom_text', distance_pct: distance === null ? null : Number(distance.toFixed(2)) };
    });
    const invStatus = !thesis ? 'no_thesis' : conditions.some((c) => c.status === 'hit') ? 'hit' : conditions.length ? 'not_hit' : 'none_set';

    const heldMs = pos.openedAt ? now.getTime() - new Date(pos.openedAt).getTime() : null;
    const horizonEnds = thesis?.horizon_ends_at ?? null;
    const horizonElapsedPct =
      horizonEnds && pos.openedAt ? Math.min(100, ((now.getTime() - new Date(pos.openedAt).getTime()) / (new Date(horizonEnds).getTime() - new Date(pos.openedAt).getTime())) * 100) : null;

    // Alerts since entry, from the trigger log.
    const changes: string[] = [];
    changes.push(`${pos.market} is ${fmtPct(moveSince)} since you opened${heldMs !== null ? ` ${fmtDuration(heldMs)} ago` : ''} (${fmtPrice(pos.entryPrice)} to ${fmtPrice(mark)}).`);
    if (pos.openedAt && /^[0-9a-f-]{36}$/i.test(pos.id)) {
      const { rows } = await this.deps.db
        .asUser(userId)
        .query<{ kind: string; fired_at: unknown }>(
          `select kind, fired_at from triggers where user_id = $1 and position_id = $2 and kind not in ('normal_move', 'close_in_drawdown') order by fired_at`,
          [userId, pos.id],
        );
      const told = alertPhrases(rows.map((r) => r.kind));
      if (told) changes.push(`Since entry sine told you about: ${told}.`);
      else changes.push('No alerts have fired for this position since entry.');
    }
    if (point.fundingRatePctPerHour !== null) {
      const pays = point.fundingRatePctPerHour > 0 === (pos.side === 'long');
      changes.push(
        `Funding is ${point.fundingRatePctPerHour.toFixed(4)}% per hour now${point.fundingPercentile !== null ? `, at the ${Math.round(point.fundingPercentile)}th percentile of its recent range` : ''}; your ${pos.side} ${pays ? 'pays' : 'receives'} it.`,
      );
    }
    if (horizonElapsedPct !== null) changes.push(`You are ${Math.round(horizonElapsedPct)}% of the way through the horizon you set.`);

    const hide = !reveal && settings.hide_pnl !== 'show';
    const loss = pos.unrealizedPnlUsd !== null && pos.collateralUsd ? (pos.unrealizedPnlUsd / pos.collateralUsd) * 100 : null;
    return {
      position: { market: pos.market, side: pos.side, leverage: pos.leverage, entry_price: pos.entryPrice, mark_price: mark, opened_at: pos.openedAt },
      thesis: {
        recorded: Boolean(thesis),
        in_your_words: thesis?.reasoning ?? null,
        horizon_ends_at: horizonEnds,
        horizon_elapsed_pct: horizonElapsedPct === null ? null : Number(horizonElapsedPct.toFixed(1)),
        target: thesis?.target ?? null,
      },
      invalidation: { status: invStatus, conditions },
      move: {
        since_entry_pct: Number(moveSince.toFixed(3)),
        against_position_pct: Number((-against).toFixed(3)),
        daily_stdev_pct: stats.daily_move_stdev_pct,
        in_daily_stdevs: stats.move_in_stdevs,
        frequency_sentence: stats.frequency?.sentence ?? null,
        once_every_days: stats.frequency?.once_every_days ?? null,
      },
      changes_since_entry: changes,
      liquidation: { price: pos.liqPrice, distance_pct: pos.liqDistancePct ?? view.liqDistancePct ?? null },
      pnl: { pct_of_collateral: hide || loss === null ? null : Number(loss.toFixed(2)), hidden: hide },
    };
  }

  private async recent(userId: string, positionRef: string): Promise<Record<string, unknown> | null> {
    const since = new Date(this.deps.now().getTime() - REUSE_MS).toISOString();
    const { rows } = await this.deps.db
      .asUser(userId)
      .query<Record<string, unknown>>(
        `select * from agent_messages where user_id = $1 and kind = 'close_checkin' and evidence->>'position_ref' = $2 and created_at >= $3 order by created_at desc limit 1`,
        [userId, positionRef, since],
      );
    return rows[0] ?? null;
  }

  private async message(userId: string, pos: AnyPos, adapter: string, card: Record<string, any>, template: string, thesis: Thesis | null, session: ToolSession): Promise<FeedMessage> {
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now().toISOString();
    const positionUuid = adapter === 'paper' ? pos.id : null;
    const prev = await this.recent(userId, pos.id);
    const evidence = {
      position_ref: pos.id,
      adapter,
      card,
      tool_calls: session.calls,
      template_body: template,
    };

    let row: Record<string, unknown>;
    if (prev) {
      // Reuse the recent check-in: refresh the card; keep a model-written body if there is one.
      const keepBody = prev.generator === 'llm';
      const ev = { ...(prev.evidence as Record<string, unknown>), ...evidence };
      const { rows } = await db.query<Record<string, unknown>>(
        `update agent_messages set card = $2, evidence = $3, body = case when $4 then body else $5 end, updated_at = $6, dismissed_at = null, user_action = null
         where id = $1 returning *`,
        [prev.id, JSON.stringify(card), JSON.stringify(ev), keepBody, template, now],
      );
      row = rows[0]!;
      if (keepBody || this.inflight.has(String(row.id))) return messageDto(row);
    } else {
      const { rows } = await db.query<Record<string, unknown>>(
        `insert into agent_messages (user_id, position_id, kind, body, evidence, created_at, updated_at, delivered_at, generator, severity, notified, notify_reason, card)
         values ($1, $2, 'close_checkin', $3, $4, $5, $5, $5, 'template', 'medium', false, 'inline_checkin', $6) returning *`,
        [userId, positionUuid, template, JSON.stringify({ ...evidence, generator: 'template' }), now, JSON.stringify(card)],
      );
      row = rows[0]!;
    }
    if (this.deps.llm.mode === 'off') return messageDto(row);

    const id = String(row.id);
    const call = this.deps.llm
      .complete({
        purpose: 'checkin',
        tier: 'strong',
        system: CHECKIN_SYSTEM,
        user: checkinPrompt(card, template),
        tools: TOOL_DEFS,
        runTool: (name, input) => session.run(name, input),
        maxTokens: 600,
        timeoutMs: 20_000,
        fixtureKey: 'checkin',
        userId,
      })
      .then(async (res) => this.store(userId, id, res, thesis, session))
      .catch((err) => {
        this.log(`agent: check-in model call failed: ${(err as Error).message}`);
        return null;
      })
      .finally(() => this.inflight.delete(id));
    this.inflight.set(id, call);

    const budget = this.deps.budgetMs ?? 1800;
    const winner = await Promise.race([call, new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), budget).unref())]);
    if (winner && winner !== 'timeout') return winner as FeedMessage;
    return messageDto(row);
  }

  /** Store the model's answer if it passes the guard. Returns the updated message or null. */
  private async store(userId: string, id: string, res: LlmResult | null, thesis: Thesis | null, session: ToolSession): Promise<FeedMessage | null> {
    if (!res) return null;
    const g = checkAdvice(res.text, thesis ? [thesis.reasoning] : []);
    const db = this.deps.db.asUser(userId);
    const llm = { model: res.model, source: res.source, usage: res.usage, latency_ms: res.latency_ms };
    if (!g.ok) {
      await db.query(`update agent_messages set evidence = evidence || $2::jsonb where id = $1`, [id, JSON.stringify({ llm: { ...llm, rejected_text: res.text, guard: g.violations } })]);
      this.log(`agent: check-in text rejected by the advice guard (${g.violations.map((v) => v.rule).join(',')}); template kept`);
      return null;
    }
    const { rows } = await db.query<Record<string, unknown>>(
      `update agent_messages set body = $2, generator = 'llm', model = $3, updated_at = $4, evidence = evidence || $5::jsonb where id = $1 returning *`,
      [id, res.text, res.model, this.deps.now().toISOString(), JSON.stringify({ llm, generator: 'llm', tool_calls: session.calls })],
    );
    return rows[0] ? messageDto(rows[0]) : null;
  }
}

/** Two to four sentences from the card. */
export function checkinTemplate(market: string, side: string, card: Record<string, any>): string {
  const t = card.thesis;
  const inv = card.invalidation;
  const move = card.move;
  const q = quoteThesis(t.in_your_words, 160);
  const nearest = (inv.conditions as Array<{ type: string; description: string; distance_pct: number | null; status: string }>)
    .filter((c) => c.type === 'price_level' && c.status === 'active' && c.distance_pct !== null)
    .sort((a, b) => a.distance_pct! - b.distance_pct!)[0];
  const parts: string[] = [];
  parts.push(q ? `When you opened this ${market} ${side}, you wrote: ${quoted(q)}` : `You did not record a thesis for this ${market} ${side}.`);
  if (inv.status === 'not_hit') parts.push(`None of your invalidation conditions has been hit${nearest ? `; the nearest, ${nearest.description}, is ${fmtAbsPct(nearest.distance_pct)} away` : ''}.`);
  else if (inv.status === 'none_set') parts.push('You set no invalidation condition the agent can check.');
  const freq = move.frequency_sentence ? ` ${move.frequency_sentence}` : '';
  parts.push(`${market} is ${fmtPct(move.since_entry_pct)} since entry${move.in_daily_stdevs !== null ? `, about ${Math.abs(move.in_daily_stdevs).toFixed(1)} typical daily moves` : ''}.${freq}`);
  const changed = (card.changes_since_entry as string[]).find((c) => c.startsWith('Since entry') || c.startsWith('No alerts'));
  if (changed) parts.push(changed);
  return parts.join(' ');
}

function checkinPrompt(card: Record<string, unknown>, template: string): string {
  return [
    'The trader asked to close this position while it is at a loss. Check-in card facts (JSON):',
    JSON.stringify(card),
    '',
    'A plain factual draft from the same data, for reference (you may rewrite it):',
    template,
    '',
    'Write the check-in now: two to four sentences, information only.',
  ].join('\n');
}

