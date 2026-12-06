/**
 * Trigger engine. Runs the plain-code rules in triggers.ts on a schedule and on events, stores a
 * `triggers` row with a data snapshot each time one fires, decides whether it notifies, and hands
 * notifying triggers to the Notifier (a stub until push delivery exists).
 *
 * It never touches a trade. Work started by a trading endpoint (a close request, a confirmed
 * order) is queued in the background and never awaited by that endpoint.
 */
import type { Db } from '../db/index.js';
import { iso, n } from '../db/index.js';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import type { PaperAdapter, PaperEvent, PaperPosition } from '../perps/paper/adapter.js';
import type { Position } from '../perps/types.js';
import { storedSeverity, type FiredTrigger, type TriggerKind } from './index.js';
import { loadSettings, type Settings } from './settings.js';
import { loadThesis, type Thesis } from './thesis.js';
import {
  evaluateCloseRequest,
  evaluateOvertrading,
  evaluatePosition,
  notifyDecision,
  type Candidate,
  type PositionView,
} from './triggers.js';
import { syncVenueRows, VENUE_ADAPTER } from './venue.js';
import { maybeWelcome } from './welcome.js';

/** Delivery of notifying triggers. Push (Expo) arrives later; until then this is a stub. */
export interface Notifier {
  notify(t: FiredTrigger): Promise<void>;
}

export class LogNotifier implements Notifier {
  constructor(private readonly log: (m: string) => void = () => {}) {}
  async notify(t: FiredTrigger) {
    this.log(`notify (stub, not delivered): ${t.kind} severity=${t.severity} user=${t.userId.slice(0, 8)}`);
  }
}

export interface EngineOptions {
  now?: () => Date;
  notifier?: Notifier;
  logger?: (m: string) => void;
  /** Read-only live venue (Phoenix): positions with a venue row are evaluated with the same rules. */
  venue?: { getPositions(wallet: string): Promise<Position[]> };
  /** Gap between venue reads for different users, to stay inside the venue's rate limit. */
  venueSpacingMs?: number;
}

export function toView(p: Position): PositionView {
  return {
    id: p.id,
    market: p.market,
    side: p.side,
    size: p.size,
    entryPrice: p.entryPrice,
    markPrice: p.markPrice,
    leverage: p.leverage,
    liqPrice: p.liqPrice,
    liqDistancePct: p.liqDistancePct ?? null,
    marginHealth: p.marginHealth,
    unrealizedPnlUsd: p.unrealizedPnlUsd,
    collateralUsd: p.collateralUsd,
    openedAt: p.openedAt,
  };
}

export class TriggerEngine {
  private readonly now: () => Date;
  private readonly notifier: Notifier;
  private readonly log: (m: string) => void;
  private queue: Promise<void> = Promise.resolve();
  private pendingJobs = 0;
  private readonly firedListeners = new Set<(t: FiredTrigger) => void>();
  private unsubscribe: (() => void) | null = null;
  private readonly venue: EngineOptions['venue'];
  private readonly venueSpacingMs: number;
  /** Extra passes run at the end of every tick (the trader's watches). */
  private readonly passes: Array<{ name: string; run: () => Promise<unknown> }> = [];

  constructor(
    private readonly db: Db,
    private readonly paper: PaperAdapter,
    private readonly feed: MarketFeed,
    opts: EngineOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.notifier = opts.notifier ?? new LogNotifier(opts.logger);
    this.log = opts.logger ?? (() => {});
    this.venue = opts.venue;
    this.venueSpacingMs = opts.venueSpacingMs ?? 0;
  }

  /** Listen to paper events: liquidations fire `liquidated`; confirmed trades run the overtrading check. */
  start() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.paper.onEvent((e) => this.onPaperEvent(e));
  }

  stop() {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Run fn at the end of every tick; its failure is logged and never stops the tick. */
  addPass(name: string, run: () => Promise<unknown>) {
    this.passes.push({ name, run });
  }

  onFired(cb: (t: FiredTrigger) => void) {
    this.firedListeners.add(cb);
    return () => this.firedListeners.delete(cb);
  }

  /** Queue work in the background. Callers never await it. */
  background(name: string, fn: () => Promise<unknown>) {
    this.pendingJobs++;
    this.queue = this.queue
      .then(() => new Promise<void>((res) => setImmediate(res)))
      .then(fn)
      .then(
        () => {},
        (err) => this.log(`agent: ${name} failed: ${(err as Error).message}`),
      )
      .finally(() => {
        this.pendingJobs--;
      });
  }

  /** Wait until all queued background work has finished (tests and the harness). */
  async drain() {
    while (this.pendingJobs > 0) await this.queue;
  }

  private onPaperEvent(e: PaperEvent) {
    if (e.type === 'liquidated') {
      this.background('liquidated', () => this.recordLiquidation(e.userId, e.positionId, e.price));
    } else {
      this.background('overtrading', () => this.checkOvertrading(e.userId));
    }
  }

  // ---------------------------------------------------------------- storage

  /** Store a candidate unless it is de-duplicated; returns the fired trigger or null. */
  private async fire(userId: string, c: Candidate, settings: Settings): Promise<FiredTrigger | null> {
    const db = this.db.asUser(userId);
    const now = this.now();
    if (c.liqLevelPct !== undefined) {
      const st = await db.query<{ value: { armed?: boolean } }>(`select value from trigger_state where user_id = $1 and key = $2`, [
        userId,
        c.dedupeKey,
      ]);
      if (st.rows[0] && st.rows[0].value.armed === false) return null;
    } else {
      const prev = await db.query<{ fired_at: unknown }>(
        `select fired_at from triggers where user_id = $1 and dedupe_key = $2 order by fired_at desc limit 1`,
        [userId, c.dedupeKey],
      );
      if (prev.rows[0]) {
        if (c.cooldownHours === null) return null;
        const last = new Date(iso(prev.rows[0].fired_at)!).getTime();
        if (now.getTime() - last < c.cooldownHours * 3600_000) return null;
      }
    }
    const decision = notifyDecision(c.kind, c.severity, settings, now);
    const fired = await db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `insert into triggers (user_id, position_id, kind, severity, fired_at, data_snapshot, notify, notify_reason, dedupe_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [userId, c.positionId, c.kind, c.severity, now.toISOString(), JSON.stringify(c.snapshot), decision.notify, decision.reason, c.dedupeKey],
      );
      if (c.invalidationId) {
        await tx.query(`update invalidations set status = 'hit', hit_at = $2, hit_snapshot = $3 where id = $1 and status = 'active'`, [
          c.invalidationId,
          now.toISOString(),
          JSON.stringify(c.snapshot),
        ]);
      }
      if (c.liqLevelPct !== undefined) {
        await tx.query(
          `insert into trigger_state (user_id, key, value, updated_at) values ($1, $2, $3, $4)
           on conflict (user_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
          [userId, c.dedupeKey, JSON.stringify({ armed: false, level_pct: c.liqLevelPct }), now.toISOString()],
        );
      }
      return ins.rows[0]!.id;
    });
    const t: FiredTrigger = {
      id: fired,
      kind: c.kind,
      userId,
      positionId: c.positionId,
      severity: c.severity,
      firedAt: now.toISOString(),
      notify: decision.notify,
      notifyReason: decision.reason,
      dataSnapshot: c.snapshot,
    };
    this.log(`agent: trigger ${t.kind} (${t.severity}, ${t.notify ? 'notify' : t.notifyReason}) position=${t.positionId?.slice(0, 8) ?? '-'}`);
    for (const l of this.firedListeners) l(t);
    if (t.notify) await this.notifier.notify(t).catch((err) => this.log(`agent: notifier failed: ${(err as Error).message}`));
    return t;
  }

  /** Re-arm liquidation-distance levels once the position has moved well away from them. */
  private async rearmLiq(userId: string, p: PositionView, settings: Settings) {
    if (p.liqDistancePct === null) return;
    const t = settings.triggers.liq_distance;
    for (const lvl of [t.warn_pct, t.critical_pct]) {
      if (p.liqDistancePct > lvl + t.rearm_buffer_pct) {
        await this.db
          .asUser(userId)
          .query(`delete from trigger_state where user_id = $1 and key = $2`, [userId, `liq_distance:${p.id}:${lvl}`]);
      }
    }
  }

  // ---------------------------------------------------------------- evaluation

  /** Run the position rules for one position (paper or venue) and store what fires. */
  private async evaluateOne(userId: string, view: PositionView, point: MarketPoint, settings: Settings): Promise<FiredTrigger[]> {
    const thesis = await loadThesis(this.db.asUser(userId), view.id);
    await this.rearmLiq(userId, view, settings);
    const fired: FiredTrigger[] = [];
    for (const c of evaluatePosition({ position: view, thesis, market: point, triggers: settings.triggers, now: this.now() })) {
      const t = await this.fire(userId, c, settings);
      if (t) fired.push(t);
    }
    return fired;
  }

  /** Evaluate every open paper position of one user. */
  async evaluateUser(userId: string): Promise<FiredTrigger[]> {
    const settings = await loadSettings(this.db.asUser(userId), userId);
    if (!settings.agent_enabled) return [];
    const positions = await this.paper.listPositions(userId, 'open');
    const fired: FiredTrigger[] = [];
    const points = new Map<string, MarketPoint>();
    for (const pos of positions) {
      if (pos.markPrice === null) continue;
      let point = points.get(pos.market);
      if (!point) {
        point = await this.feed.point(pos.market);
        points.set(pos.market, point);
      }
      fired.push(...(await this.evaluateOne(userId, toView(pos), point, settings)));
    }
    return fired;
  }

  /**
   * Evaluate one user's live venue positions: one read of their Phoenix account, then the same
   * rules as paper. Rows are synced only after a successful read, so an outage closes nothing.
   */
  async evaluateVenueUser(userId: string, wallet: string): Promise<FiredTrigger[]> {
    if (!this.venue) return [];
    const db = this.db.asUser(userId);
    const settings = await loadSettings(db, userId);
    if (!settings.agent_enabled) return [];
    const positions = await this.venue.getPositions(wallet);
    const rows = await syncVenueRows(db, userId, positions, this.now());
    const fired: FiredTrigger[] = [];
    for (const pos of positions) {
      const row = rows.get(pos.id);
      if (!row || pos.markPrice === null) continue;
      const point = await this.feed.point(pos.market).catch(() => null);
      if (!point) continue;
      // Price conditions are checked against the venue's own mark.
      const view = { ...toView(pos), id: row.id, openedAt: row.opened_at };
      fired.push(...(await this.evaluateOne(userId, view, { ...point, price: pos.markPrice }, settings)));
    }
    return fired;
  }

  /** Users with an open venue row: the only ones whose Phoenix account the engine reads. */
  async tickVenue(): Promise<FiredTrigger[]> {
    if (!this.venue) return [];
    const { rows } = await this.db.query<{ user_id: string; wallet_address: string }>(
      `select distinct p.user_id, u.wallet_address from positions p join users u on u.id = p.user_id
       where p.adapter = $1 and p.status = 'open'`,
      [VENUE_ADAPTER],
    );
    const fired: FiredTrigger[] = [];
    for (const [i, r] of rows.entries()) {
      if (i > 0 && this.venueSpacingMs > 0) await new Promise((res) => setTimeout(res, this.venueSpacingMs));
      try {
        fired.push(...(await this.evaluateVenueUser(r.user_id, r.wallet_address)));
      } catch (err) {
        this.log(`agent: venue evaluation failed for a user: ${(err as Error).message}`);
      }
    }
    return fired;
  }

  /** One engine pass: bring paper positions up to date (funding, liquidations), then run the rules. */
  async tick(): Promise<FiredTrigger[]> {
    await this.paper.syncAll();
    const { rows } = await this.db.query<{ user_id: string }>(
      `select distinct user_id from positions where status = 'open' and adapter = 'paper'`,
    );
    const fired: FiredTrigger[] = [];
    for (const r of rows) {
      try {
        fired.push(...(await this.evaluateUser(r.user_id)));
        await maybeWelcome(this.db, r.user_id, this.now());
      } catch (err) {
        this.log(`agent: evaluation failed for a user: ${(err as Error).message}`);
      }
    }
    fired.push(...(await this.tickVenue()));
    for (const p of this.passes) {
      try {
        await p.run();
      } catch (err) {
        this.log(`agent: ${p.name} pass failed: ${(err as Error).message}`);
      }
    }
    return fired;
  }

  async recordLiquidation(userId: string, positionId: string, price: number): Promise<FiredTrigger | null> {
    const settings = await loadSettings(this.db.asUser(userId), userId);
    // The master switch is honoured here too; the position itself still shows status "liquidated".
    if (!settings.agent_enabled) return null;
    const pos = await this.paper.getPosition(userId, positionId);
    return this.fire(
      userId,
      {
        kind: 'liquidated',
        severity: storedSeverity('liquidated'),
        positionId,
        dedupeKey: `liquidated:${positionId}`,
        cooldownHours: null,
        snapshot: {
          position: pos
            ? { market: pos.market, side: pos.side, size: pos.size, entry_price: pos.entryPrice, leverage: pos.leverage, collateral_usd: pos.collateralUsd, opened_at: pos.openedAt, closed_at: pos.closedAt }
            : null,
          liquidation_price: price,
          funding_paid_usd: pos?.fundingPaidUsd ?? null,
        },
      },
      settings,
    );
  }

  /**
   * A close was requested. Call without awaiting: it schedules the close_in_drawdown check in the
   * background so the close is never delayed. The position is passed as it was when the close was
   * requested, so the check still runs if the close is confirmed first.
   */
  closeRequested(userId: string, position: PaperPosition, pct: number) {
    this.background('close_in_drawdown', () => this.evaluateClose(userId, position, pct));
  }

  async evaluateClose(userId: string, position: PaperPosition, pct: number): Promise<FiredTrigger | null> {
    const settings = await loadSettings(this.db.asUser(userId), userId);
    if (position.status !== 'open') return null;
    const point = await this.feed.point(position.market);
    const thesis: Thesis | null = await loadThesis(this.db.asUser(userId), position.id);
    const c = evaluateCloseRequest({ position: toView(position), thesis, market: point, settings, pct, now: this.now() });
    return c ? this.fire(userId, c, settings) : null;
  }

  async checkOvertrading(userId: string): Promise<FiredTrigger | null> {
    const settings = await loadSettings(this.db.asUser(userId), userId);
    if (!settings.agent_enabled || !settings.triggers.overtrading.enabled) return null;
    const t = settings.triggers.overtrading;
    const now = this.now();
    const windowStart = new Date(now.getTime() - t.window_hours * 3600_000).toISOString();
    const baseStart = new Date(now.getTime() - t.window_hours * 3600_000 - t.baseline_days * 86400_000).toISOString();
    const { rows } = await this.db.asUser(userId).query<{ recent: unknown; baseline: unknown }>(
      `select
         count(*) filter (where created_at >= $2) as recent,
         count(*) filter (where created_at >= $3 and created_at < $2) as baseline
       from decisions where user_id = $1 and created_at <= $4`,
      [userId, windowStart, baseStart, now.toISOString()],
    );
    const c = evaluateOvertrading({
      recentCount: n(rows[0]?.recent),
      baselineDailyAvg: n(rows[0]?.baseline) / t.baseline_days,
      baselineDays: t.baseline_days,
      triggers: settings.triggers,
      now,
    });
    return c ? this.fire(userId, c, settings) : null;
  }

  /** Recent fired triggers for a user (newest first). */
  async recent(userId: string, limit = 50) {
    const { rows } = await this.db.asUser(userId).query<Record<string, unknown>>(
      `select * from triggers where user_id = $1 order by fired_at desc limit $2`,
      [userId, limit],
    );
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as TriggerKind,
      severity: r.severity as string,
      position_id: (r.position_id as string | null) ?? null,
      fired_at: iso(r.fired_at)!,
      notify: Boolean(r.notify),
      notify_reason: (r.notify_reason as string | null) ?? null,
      data_snapshot: r.data_snapshot as Record<string, unknown>,
    }));
  }
}
