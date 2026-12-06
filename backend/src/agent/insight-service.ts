/**
 * Loads what the overview, "since you last looked", plan status and the order preview need, and
 * hands it to the pure functions in insights.ts. No model call anywhere here.
 *
 * Positions come from the account the server trades on (the same ones GET /portfolio shows):
 * practice positions on the paper adapter, the wallet's Phoenix positions on the live one. Live
 * figures the venue does not give (realized results, a free-collateral figure this maths can use)
 * are left out rather than guessed.
 */
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import type { PaperAdapter } from '../perps/paper/adapter.js';
import { OrderRejectedError, type Position } from '../perps/types.js';
import {
  buildOverview,
  diffSnapshots,
  firstPattern,
  planStatuses,
  snapshotOf,
  NOTHING_CHANGED,
  type ChangeRow,
  type FiredWatch,
  type HistoryTrade,
  type Overview,
  type OverviewPosition,
  type PlanRow,
  type PositionSnapshot,
} from './insights.js';
import { effectiveLevel } from './portfolio.js';
import { loadSettings, type Settings } from './settings.js';
import { loadThesis, type Thesis } from './thesis.js';
import type { PositionView } from './triggers.js';
import { isUuid, type VenueReader } from './live.js';
import { isVenueId, syncVenueRows, venueRows } from './venue.js';
import type { TradeRecordService } from '../record/service.js';
import { loadWatches } from './watch-service.js';
import type { Watch } from './watches.js';

/** A trader's own watch as a "watching" row: listed first, id watch:<id>. */
export function watchEntry(w: Watch) {
  const q = w.text.length > 80 ? `${w.text.slice(0, 79).trimEnd()}…` : w.text;
  return {
    id: `watch:${w.id}`,
    title: w.summary,
    detail: w.paused ? 'Paused' : `You asked: "${q}"`,
    market: w.rule.market,
    position_id: w.rule.position_id,
  };
}

/** The engine's view of a position (kept here so this module does not import the engine). */
function toView(p: Position): PositionView {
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

export interface InsightDeps {
  db: Db;
  feed: MarketFeed;
  paper: PaperAdapter;
  now: () => Date;
  /** Read-only live venue (Phoenix). */
  venue?: VenueReader;
  /** True when the server trades on the venue: positions are the wallet's Phoenix positions. */
  venueAlways?: boolean;
  /** The trade record: realized results of closed trades, practice and live. */
  record?: TradeRecordService;
}

/** One open position with the ids the API and the database use for it. */
export interface HeldPosition {
  pos: Position;
  /** positions row uuid (plans, snapshots). */
  rowId: string;
  /** The id the app knows (uuid for practice, phoenix:0:SOL for live). */
  externalId: string;
  horizonClass: 'short' | 'medium' | 'long' | null;
}

export interface PositionChanges {
  as_of: string;
  since: string | null;
  changed: boolean;
  rows: ChangeRow[];
  summary: string;
  plan: PlanRow[];
}

export const FIRST_LOOK = 'Changes show from your next visit.';
/** A fired watch stays an overview item this long (while it still holds and its message is not dismissed). */
export const FIRED_WATCH_HOURS = 24;

export class InsightService {
  constructor(private readonly deps: InsightDeps) {}

  private get live() {
    return Boolean(this.deps.venueAlways && this.deps.venue);
  }

  private async wallet(userId: string): Promise<string | null> {
    const { rows } = await this.deps.db.asUser(userId).query<{ wallet_address: string }>(`select wallet_address from users where id = $1`, [userId]);
    return rows[0]?.wallet_address ?? null;
  }

  private async horizonClasses(db: Db, ids: string[]) {
    if (!ids.length) return new Map<string, HeldPosition['horizonClass']>();
    const { rows } = await db.query<{ id: string; horizon_class: HeldPosition['horizonClass'] }>(`select id, horizon_class from positions where id = any($1::uuid[])`, [ids]);
    return new Map(rows.map((r) => [r.id, r.horizon_class]));
  }

  /** Open positions on the account the server trades on. */
  async openPositions(userId: string): Promise<HeldPosition[]> {
    const db = this.deps.db.asUser(userId);
    if (this.live) {
      const wallet = await this.wallet(userId);
      if (!wallet) return [];
      const positions = await this.deps.venue!.getPositions(wallet);
      const rows = await syncVenueRows(db, userId, positions, this.deps.now());
      const out: HeldPosition[] = [];
      for (const p of positions) {
        const row = rows.get(p.id);
        if (!row) continue;
        out.push({ pos: { ...p, openedAt: p.openedAt ?? row.opened_at }, rowId: row.id, externalId: p.id, horizonClass: row.horizon_class });
      }
      return out;
    }
    const ps = await this.deps.paper.listPositions(userId, 'open');
    const classes = await this.horizonClasses(db, ps.map((p) => p.id));
    return ps.map((p) => ({ pos: p, rowId: p.id, externalId: p.id, horizonClass: classes.get(p.id) ?? null }));
  }

  /** One of the trader's open positions by the id the app knows. null when it is not theirs or not open. */
  async findPosition(userId: string, id: string): Promise<HeldPosition | null> {
    if (isVenueId(id)) {
      if (!this.deps.venue) return null;
      const wallet = await this.wallet(userId);
      if (!wallet) return null;
      const pos = (await this.deps.venue.getPositions(wallet)).find((p) => p.id === id);
      if (!pos) return null;
      const db = this.deps.db.asUser(userId);
      // The row exists once the venue position has been seen; create it now when it has not.
      let row = (await venueRows(db, userId, [id])).get(id);
      if (!row) row = (await syncVenueRows(db, userId, [pos], this.deps.now())).get(id);
      if (!row) return null;
      return { pos: { ...pos, openedAt: pos.openedAt ?? row.opened_at }, rowId: row.id, externalId: id, horizonClass: row.horizon_class };
    }
    if (!isUuid(id)) return null;
    const p = await this.deps.paper.getPosition(userId, id);
    if (!p || p.status !== 'open') return null;
    const classes = await this.horizonClasses(this.deps.db.asUser(userId), [p.id]);
    return { pos: p, rowId: p.id, externalId: p.id, horizonClass: classes.get(p.id) ?? null };
  }

  private async point(market: string, mark: number | null): Promise<MarketPoint | null> {
    const pt = await this.deps.feed.point(market).catch(() => null);
    if (!pt) return null;
    // Price conditions are checked against the position's own mark (the venue's on the live adapter).
    return mark !== null ? { ...pt, price: mark } : pt;
  }

  private async lastSeen(db: Db, rowIds: string[]): Promise<Map<string, PositionSnapshot>> {
    if (!rowIds.length) return new Map();
    const { rows } = await db.query<{ position_id: string; snapshot: PositionSnapshot }>(`select position_id, snapshot from position_views where position_id = any($1::uuid[])`, [rowIds]);
    return new Map(rows.map((r) => [r.position_id, r.snapshot]));
  }

  private plan(thesis: Thesis | null, h: HeldPosition, point: MarketPoint | null): PlanRow[] {
    if (!thesis || !point) return [];
    return planStatuses(thesis, toView(h.pos), point, this.deps.now());
  }

  // ---------------------------------------------------------------- since you last looked

  /** Changes since the last look, and the plan's condition status. Reading never moves the baseline. */
  async changes(userId: string, id: string, opts: { reveal?: boolean } = {}): Promise<PositionChanges> {
    const h = await this.findPosition(userId, id);
    if (!h) throw new OrderRejectedError('not_found', 'Position not found');
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const [settings, thesis, point, seen] = await Promise.all([
      loadSettings(db, userId),
      loadThesis(db, h.rowId),
      this.point(h.pos.market, h.pos.markPrice),
      this.lastSeen(db, [h.rowId]),
    ]);
    const plan = this.plan(thesis, h, point);
    const before = seen.get(h.rowId) ?? null;
    const base = { as_of: now.toISOString(), plan };
    if (!before) return { ...base, since: null, changed: false, rows: [], summary: FIRST_LOOK };
    const after = snapshotOf(h.pos, point?.fundingRatePctPerHour ?? null, now, plan);
    const hidePnl = effectiveLevel(settings.hide_pnl, { longTerm: h.horizonClass === 'long', reveal: opts.reveal }) !== 'show';
    const d = diffSnapshots(
      { market: h.pos.market, side: h.pos.side, leverage: h.pos.leverage, before, after, liqLevels: settings.triggers.liq_distance, hidePnl },
      now,
    );
    return { ...base, since: before.at, changed: d.changed, rows: d.rows, summary: d.changed ? d.summary : NOTHING_CHANGED };
  }

  /** Store the position's figures now as the new "last seen" baseline. */
  async markSeen(userId: string, id: string): Promise<void> {
    const h = await this.findPosition(userId, id);
    if (!h) throw new OrderRejectedError('not_found', 'Position not found');
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const [thesis, point] = await Promise.all([loadThesis(db, h.rowId), this.point(h.pos.market, h.pos.markPrice)]);
    const snap = snapshotOf(h.pos, point?.fundingRatePctPerHour ?? null, now, this.plan(thesis, h, point));
    await db.query(
      `insert into position_views (position_id, user_id, snapshot, seen_at) values ($1, $2, $3, $4)
       on conflict (position_id) do update set snapshot = excluded.snapshot, seen_at = excluded.seen_at`,
      [h.rowId, userId, JSON.stringify(snap), now.toISOString()],
    );
  }

  // ---------------------------------------------------------------- history

  /**
   * Positions opened or closed in the last `days`, oldest first, with whether each had a plan.
   * Results come from the trade record, practice and live (live: exact once the venue's history is
   * imported, sine's estimate before that).
   */
  async history(userId: string, days = 30): Promise<HistoryTrade[]> {
    const since = new Date(this.deps.now().getTime() - days * 86400_000).toISOString();
    const { rows } = await this.deps.db.asUser(userId).query<Record<string, unknown>>(
      `select p.id, p.market, p.side, p.leverage, p.max_leverage, p.opened_at, p.closed_at, p.realized_pnl, p.status, p.adapter,
              exists (select 1 from theses t where t.position_id = p.id) as had_plan
       from positions p where p.user_id = $1 and (p.opened_at >= $2 or p.closed_at >= $2) order by p.opened_at asc`,
      [userId, since],
    );
    const closed = this.deps.record ? await this.deps.record.fields(userId, rows.filter((r) => r.status !== 'open').map((r) => String(r.id))) : new Map();
    return rows.map((r) => {
      const lev = nn(r.max_leverage) ?? nn(r.leverage);
      const rec = closed.get(String(r.id))?.record ?? null;
      return {
        id: String(r.id),
        market: String(r.market),
        side: r.side as 'long' | 'short',
        leverage: lev !== null && lev > 0 ? lev : null,
        opened_at: iso(r.opened_at)!,
        closed_at: r.status === 'open' ? null : iso(r.closed_at),
        realized_pnl_usd: rec ? rec.realized_pnl_usd : r.adapter === 'paper' && r.status !== 'open' ? nn(r.realized_pnl) : null,
        had_plan: Boolean(r.had_plan),
      };
    });
  }

  /** Net realized result over the last 24 hours: practice from its fills, live from the trade record (null when nothing there is known). */
  async realized24h(userId: string): Promise<number | null> {
    if (this.live) {
      if (!this.deps.record) return null;
      const trades = await this.deps.record.closed(userId, { days: 1, account: 'live' });
      const known = trades.filter((t) => t.realized_pnl_usd !== null);
      return known.length ? known.reduce((s, t) => s + t.realized_pnl_usd!, 0) : trades.length ? null : 0;
    }
    const db = this.deps.db.asUser(userId);
    const since = new Date(this.deps.now().getTime() - 86400_000).toISOString();
    const closes = await db.query<{ total: unknown }>(
      `select coalesce(sum(coalesce((result->>'realized_pnl_usd')::numeric, 0) - coalesce((result->>'fee_usd')::numeric, 0)), 0) as total
       from pending_txs where user_id = $1 and adapter = 'paper' and kind in ('close', 'reduce') and confirmed_at >= $2 and result is not null`,
      [userId, since],
    );
    // A liquidation loses the position's whole margin.
    const liq = await db.query<{ total: unknown }>(
      `select coalesce(sum(collateral), 0) as total from positions where user_id = $1 and adapter = 'paper' and status = 'liquidated' and closed_at >= $2`,
      [userId, since],
    );
    return Number(closes.rows[0]?.total ?? 0) - Number(liq.rows[0]?.total ?? 0);
  }

  // ---------------------------------------------------------------- overview

  async overview(userId: string): Promise<Overview & { as_of: string }> {
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const settings = await loadSettings(db, userId);
    const held = settings.agent_enabled ? await this.openPositions(userId) : [];
    const seen = await this.lastSeen(db, held.map((h) => h.rowId));
    const positions: OverviewPosition[] = [];
    for (const h of held) {
      const [thesis, point] = await Promise.all([loadThesis(db, h.rowId).catch(() => null), this.point(h.pos.market, h.pos.markPrice)]);
      const plan = this.plan(thesis, h, point);
      const s = seen.get(h.rowId);
      const mark = h.pos.markPrice;
      positions.push({
        id: h.externalId,
        market: h.pos.market,
        side: h.pos.side,
        leverage: h.pos.leverage,
        notional_usd: h.pos.notionalUsd ?? (mark !== null ? Math.abs(h.pos.size * mark) : null),
        collateral_usd: Number.isFinite(h.pos.collateralUsd) ? h.pos.collateralUsd : null,
        liq_distance_pct: h.pos.liqDistancePct ?? null,
        plan,
        has_plan: thesis !== null,
        last_seen: s ? { at: s.at, liq_distance_pct: s.liq_distance_pct, plan_met: s.plan_met } : null,
        funding_rate_pct_per_hour: point?.fundingRatePctPerHour ?? null,
        funding_percentile: point?.fundingPercentile ?? null,
      });
    }
    const pattern = settings.agent_enabled
      ? firstPattern(
          await this.history(userId),
          held.map((h) => ({ id: h.rowId, market: h.pos.market, side: h.pos.side, leverage: h.pos.leverage })),
          now,
        )
      : null;
    const fired = settings.agent_enabled ? await this.firedWatches(db, userId).catch(() => [] as FiredWatch[]) : [];
    const o = buildOverview({
      fired,
      agentEnabled: settings.agent_enabled,
      checkinsEnabled: settings.checkins_enabled,
      triggers: settings.triggers,
      rules: settings.rules,
      positions,
      pattern,
      hideMoney: settings.hide_pnl !== 'show',
    });
    const own = settings.agent_enabled ? await loadWatches(db, userId).catch(() => [] as Watch[]) : [];
    return { as_of: now.toISOString(), ...o, watching: [...own.map(watchEntry), ...o.watching] };
  }

  /**
   * The trader's watches that fired in the last 24 hours and still hold (not re-armed, not paused),
   * with the feed message each wrote; a dismissed message drops the item.
   */
  async firedWatches(db: Db, userId: string): Promise<FiredWatch[]> {
    const since = new Date(this.deps.now().getTime() - FIRED_WATCH_HOURS * 3600_000).toISOString();
    const { rows } = await db.query<{ id: string; summary: string; rule: { market?: string | null } }>(
      `select id, summary, rule from watches where user_id = $1 and not paused and not armed and last_fired_at >= $2 order by last_fired_at desc`,
      [userId, since],
    );
    if (!rows.length) return [];
    const msgs = await db.query<{ body: string; evidence: any }>(
      `select body, evidence from agent_messages where user_id = $1 and kind = 'watch' and dismissed_at is null and created_at >= $2 order by created_at desc`,
      [userId, since],
    );
    const out: FiredWatch[] = [];
    for (const w of rows) {
      const m = msgs.rows.find((x) => String(x.evidence?.trigger?.data_snapshot?.watch?.id ?? '') === String(w.id));
      if (m) out.push({ id: String(w.id), summary: w.summary, market: w.rule?.market ?? null, body: m.body });
    }
    return out;
  }

  /** The settings the preview reads (exposed so the route stays thin). */
  settings(userId: string): Promise<Settings> {
    return loadSettings(this.deps.db.asUser(userId), userId);
  }
}
