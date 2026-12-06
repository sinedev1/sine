/**
 * Wave 3 reads, loaded here and handed to pure functions: the trading fingerprint ("How you
 * trade"), a position's replay, notable markets and the daily brief. No model call anywhere here:
 * code computes every number and every sentence is a template. Paper and live positions both count
 * (positions come through InsightService, closed trades through the trade record).
 */
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';
import { ASSETS } from '../market/assets.js';
import type { CandleInterval } from '../market/dto.js';
import type { MarketService } from '../market/service.js';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import type { PaperAdapter } from '../perps/paper/adapter.js';
import type { Side } from '../perps/types.js';
import { buildReplay, replayInterval, type Replay } from '../record/replay.js';
import { planFacts, type TradeRecordService } from '../record/service.js';
import { factMoney, factPct, factPrice } from './chat-facts.js';
import { buildFingerprint, FINGERPRINT_DAYS, type Fingerprint } from './fingerprint.js';
import type { HeldPosition, InsightService } from './insight-service.js';
import { NOTHING_CHANGED, planStatuses } from './insights.js';
import { NOTABLE_NOTE, notableMarkets, type NotableItem, type NotableMarket } from './notable.js';
import { effectiveLevel } from './portfolio.js';
import { loadSettings } from './settings.js';
import { loadThesis } from './thesis.js';
import type { PositionView } from './triggers.js';
import { isVenueId } from './venue.js';

export interface HistoryDeps {
  db: Db;
  feed: MarketFeed;
  market: MarketService;
  paper: PaperAdapter;
  now: () => Date;
  insights: InsightService;
  record: TradeRecordService;
  /** True when the server trades on the venue (account value is not read there). */
  venueAlways?: boolean;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const numWord = (n: number) => (n >= 1 && n <= 9 ? ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][n - 1]! : String(n));
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// ---------------------------------------------------------------- the daily brief (pure)

/** The brief stays hidden when the app was opened less than this long ago. */
export const BRIEF_MIN_GAP_HOURS = 4;
/** A held market's move since the last open that is mentioned. */
export const BRIEF_MOVE_PCT = 2;
/** A liquidation distance this many points smaller than at the last open is mentioned. */
export const BRIEF_LIQ_POINTS = 3;
/** Funding paid since the last open below this is not mentioned. */
export const BRIEF_COST_MIN_USD = 0.01;

export interface BriefPosition {
  id: string;
  market: string;
  side: Side;
  price: number | null;
  liq_distance_pct: number | null;
  funding_paid_usd: number | null;
  plan_met: string[];
}

export interface BriefSnapshot {
  at: string;
  value_usd: number | null;
  positions: BriefPosition[];
}

export interface BriefSection {
  key: 'positions' | 'market' | 'costs' | 'plan' | 'watch';
  title: string;
  body: string;
}

export interface Brief {
  as_of: string;
  since: string | null;
  show: boolean;
  greeting: string;
  account: { value_usd: number | null; change_usd: number | null } | null;
  sections: BriefSection[];
  hidden: boolean;
}

/** "Good morning." by the trader's local hour; tzOffsetMin is minutes east of UTC (UTC+1 is 60). */
export function greetingFor(now: Date, tzOffsetMin: number): string {
  const min = (((now.getUTCHours() * 60 + now.getUTCMinutes() + Math.round(tzOffsetMin)) % 1440) + 1440) % 1440;
  const h = Math.floor(min / 60);
  if (h >= 5 && h < 12) return 'Good morning.';
  if (h >= 12 && h < 18) return 'Good afternoon.';
  return 'Good evening.';
}

const posName = (p: { market: string; side: Side }) => `${p.market} ${p.side}`;
const signedPct = (x: number) => `${x < 0 ? 'down' : 'up'} ${factPct(Math.abs(x))}`;

export function buildBrief(a: {
  now: Date;
  tzOffsetMin: number;
  before: BriefSnapshot | null;
  after: BriefSnapshot;
  /** Trades opened or closed since the last open. */
  opened: Array<{ market: string; side: Side }>;
  closed: Array<{ market: string; side: Side; liquidated: boolean }>;
  /** Watches that fired since the last open. */
  fired: Array<{ summary: string }>;
  hidePnl: boolean;
  hideAll: boolean;
}): Brief {
  const base = { as_of: a.now.toISOString(), greeting: greetingFor(a.now, a.tzOffsetMin), hidden: a.hidePnl };
  const valueNow = a.hideAll ? null : a.after.value_usd;
  if (!a.before) return { ...base, since: null, show: false, account: valueNow === null ? null : { value_usd: valueNow, change_usd: null }, sections: [] };
  const since = a.before.at;
  const sections: BriefSection[] = [];

  // Positions: what opened and closed, and liquidation distances that shrank.
  const pos: string[] = [];
  if (a.closed.length) {
    const liq = a.closed.filter((c) => c.liquidated);
    pos.push(
      `${cap(numWord(a.closed.length))} position${a.closed.length === 1 ? '' : 's'} closed: ${list(a.closed.map(posName))}.${liq.length ? ` ${liq.length === 1 ? 'One was' : `${cap(numWord(liq.length))} were`} liquidated.` : ''}`,
    );
  }
  if (a.opened.length) pos.push(`You opened ${list(a.opened.map((o) => `a ${posName(o)}`))}.`);
  const prev = new Map(a.before.positions.map((p) => [p.id, p]));
  for (const p of a.after.positions) {
    const b = prev.get(p.id);
    if (!b || !fin(b.liq_distance_pct) || !fin(p.liq_distance_pct)) continue;
    if (b.liq_distance_pct - p.liq_distance_pct >= BRIEF_LIQ_POINTS) {
      pos.push(`Your ${posName(p)} is ${factPct(p.liq_distance_pct)} from liquidation, from ${factPct(b.liq_distance_pct)}.`);
    }
  }
  if (pos.length) sections.push({ key: 'positions', title: 'Your positions', body: pos.join(' ') });

  // Market: held markets that moved since the last open.
  const moves: string[] = [];
  const seenMarket = new Set<string>();
  for (const p of a.after.positions) {
    const b = a.before.positions.find((x) => x.market === p.market && fin(x.price));
    if (!b || seenMarket.has(p.market) || !fin(p.price) || !fin(b.price) || b.price <= 0) continue;
    seenMarket.add(p.market);
    const mv = ((p.price - b.price) / b.price) * 100;
    if (Math.abs(mv) >= BRIEF_MOVE_PCT) moves.push(`${p.market} is ${signedPct(mv)}, at ${factPrice(p.price)}`);
  }
  if (moves.length) sections.push({ key: 'market', title: 'Markets you hold', body: `${cap(list(moves))}.` });

  // Costs: funding paid by positions held across both opens.
  if (!a.hidePnl) {
    let paid = 0;
    let any = false;
    for (const p of a.after.positions) {
      const b = prev.get(p.id);
      if (!b || !fin(b.funding_paid_usd) || !fin(p.funding_paid_usd)) continue;
      paid += p.funding_paid_usd - b.funding_paid_usd;
      any = true;
    }
    if (any && Math.abs(paid) >= BRIEF_COST_MIN_USD) {
      sections.push({ key: 'costs', title: 'Funding', body: paid > 0 ? `Your open positions paid ${factMoney(paid)} in funding.` : `Your open positions received ${factMoney(-paid)} in funding.` });
    }
  }

  // Plan: lines newly reached.
  const met: string[] = [];
  for (const p of a.after.positions) {
    const b = prev.get(p.id);
    const fresh = p.plan_met.filter((l) => !(b?.plan_met ?? []).includes(l));
    if (fresh.length) met.push(`${lowerFirst(fresh[0]!)} (your ${posName(p)})`);
  }
  if (met.length) sections.push({ key: 'plan', title: 'Your plan', body: `${met.length === 1 ? 'A line in your plan was reached' : 'Lines in your plans were reached'}: ${list(met)}.` });

  // Watches that fired.
  if (a.fired.length) {
    sections.push({
      key: 'watch',
      title: 'Things you asked to watch',
      body: a.fired.length === 1 ? `This happened: ${lowerFirst(a.fired[0]!.summary)}.` : `${cap(numWord(a.fired.length))} of your watches fired: ${list(a.fired.map((f) => f.summary))}.`,
    });
  }

  const recent = a.now.getTime() - new Date(since).getTime() < BRIEF_MIN_GAP_HOURS * 3600_000;
  const quiet = sections.length === 0;
  const change = valueNow !== null && fin(a.before.value_usd) && !a.hidePnl ? Math.round((valueNow - a.before.value_usd) * 100) / 100 + 0 : null;
  return {
    ...base,
    since,
    show: !recent && !quiet,
    account: valueNow === null ? null : { value_usd: valueNow, change_usd: change },
    sections: quiet ? [{ key: 'positions', title: 'Since your last visit', body: NOTHING_CHANGED }] : sections,
  };
}

// ---------------------------------------------------------------- service

const NOTABLE_TTL_MS = 60_000;

function view(h: HeldPosition): PositionView {
  const p = h.pos;
  return {
    id: h.rowId,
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

export class HistoryService {
  private notableCache: { at: number; markets: NotableMarket[] } | null = null;

  constructor(private readonly deps: HistoryDeps) {}

  // ---------------------------------------------------------------- fingerprint

  async fingerprint(userId: string, opts: { days?: number; reveal?: boolean } = {}): Promise<Fingerprint & { as_of: string }> {
    const days = Math.min(365, Math.max(7, Math.floor(opts.days ?? FINGERPRINT_DAYS)));
    const now = this.deps.now();
    await this.deps.record.refresh(userId, { waitMs: 3000 });
    const [settings, closed, history] = await Promise.all([
      loadSettings(this.deps.db.asUser(userId), userId),
      this.deps.record.closed(userId, { days }),
      this.deps.insights.history(userId, days),
    ]);
    const hidePnl = effectiveLevel(settings.hide_pnl, { reveal: opts.reveal }) !== 'show';
    const fp = buildFingerprint({
      closed: closed.map((t) => ({
        id: t.id,
        market: t.market,
        side: t.side,
        leverage: t.max_leverage ?? t.leverage,
        opened_at: t.opened_at,
        closed_at: t.closed_at,
        realized_pnl_usd: t.realized_pnl_usd,
        had_plan: t.had_plan,
        held_ms: t.held_ms,
        fees_usd: t.fees_usd,
        funding_usd: t.funding_usd,
      })),
      history,
      days,
      now,
      hidePnl,
    });
    return { as_of: now.toISOString(), ...fp };
  }

  // ---------------------------------------------------------------- replay

  /** A position (open: the id the app knows; closed: row uuid) over its candles. null when not the trader's. */
  async replay(userId: string, id: string, opts: { reveal?: boolean } = {}) {
    const now = this.deps.now();
    const db = this.deps.db.asUser(userId);
    const held = await this.deps.insights.findPosition(userId, id).catch(() => null);
    const rec = held || isVenueId(id) ? null : await this.deps.record.record(userId, id);
    if (!held && !rec) return null;
    const rowId = held ? held.rowId : rec!.id;
    const debrief = await this.deps.record.debrief(userId, rowId, { reveal: opts.reveal, openToo: true });
    if (!debrief) return null;
    const { rows } = await db.query<{ liq_price: unknown; max_size: unknown; opened_at: unknown; size: unknown }>(
      `select p.liq_price, p.opened_at, p.size,
              (select max(greatest(coalesce(e.size_before, 0), coalesce(e.size_after, 0))) from position_events e where e.position_id = p.id) as max_size
       from positions p where p.id = $1`,
      [rowId],
    );
    const row = rows[0];
    const thesis = await loadThesis(db, rowId).catch(() => null);
    const market = held ? held.pos.market : rec!.market;
    const side = held ? held.pos.side : rec!.side;
    const openedAt = held ? (held.pos.openedAt ?? iso(row?.opened_at) ?? now.toISOString()) : rec!.opened_at;
    const closedAt = held ? null : rec!.closed_at;
    const it = replayInterval(new Date(openedAt).getTime(), closedAt ? new Date(closedAt).getTime() : now.getTime(), now.getTime());
    const k = await this.deps.market.candles(market, it.interval as CandleInterval, 200).catch(() => null);
    const size = Math.max(Math.abs(held ? held.pos.size : rec!.size), nn(row?.max_size) ?? 0, nn(row?.size) ?? 0);
    const liq = held ? held.pos.liqPrice : nn(row?.liq_price);
    const r: Replay = buildReplay({
      market,
      side,
      opened_at: openedAt,
      closed_at: closedAt,
      now,
      entry_price: held ? held.pos.entryPrice : rec!.entry_price,
      exit_price: held ? held.pos.markPrice : rec!.exit_price,
      size,
      liq_price: fin(liq) && liq > 0 ? liq : null,
      plan: planFacts(thesis),
      events: debrief.events,
      candles: (k?.candles ?? []).map((c) => ({ t: c.t, t_unix: c.t_unix, o: c.o, h: c.h, l: c.l, c: c.c })),
      interval_s: it.seconds,
      funding_usd: held ? (held.pos.fundingPaidUsd ?? null) : rec!.funding_usd,
      hidePnl: debrief.hidden,
    });
    return { as_of: now.toISOString(), market, side, interval: it.interval, ...r };
  }

  // ---------------------------------------------------------------- notable markets

  private async marketReadings(): Promise<NotableMarket[]> {
    const t = Date.now();
    if (this.notableCache && t - this.notableCache.at < NOTABLE_TTL_MS) return this.notableCache.markets;
    const points = await Promise.allSettled(ASSETS.map((a) => this.deps.feed.point(a.symbol)));
    const markets = points
      .filter((p): p is PromiseFulfilledResult<MarketPoint> => p.status === 'fulfilled')
      .map(({ value: p }) => ({
        symbol: p.symbol,
        change_24h_pct: p.change24hPct,
        typical_daily_move_pct: p.dailyStdevPct,
        open_interest_change_24h_pct: p.oiChange24hPct,
        funding_rate_pct_per_hour: p.fundingRatePctPerHour,
        funding_percentile_30d: p.fundingPercentile,
      }));
    this.notableCache = { at: t, markets };
    return markets;
  }

  async notable(userId: string): Promise<{ as_of: string; items: NotableItem[]; note: string }> {
    const [markets, held, settings] = await Promise.all([
      this.marketReadings(),
      this.deps.insights.openPositions(userId).catch(() => [] as HeldPosition[]),
      loadSettings(this.deps.db.asUser(userId), userId),
    ]);
    const liq = settings.agent_enabled && settings.triggers.liq_distance.enabled ? settings.triggers.liq_distance.warn_pct : null;
    const items = notableMarkets(
      markets,
      held.map((h) => ({ market: h.pos.market, side: h.pos.side, liq_distance_pct: h.pos.liqDistancePct ?? null })),
      liq,
    );
    return { as_of: this.deps.now().toISOString(), items, note: NOTABLE_NOTE };
  }

  // ---------------------------------------------------------------- daily brief

  private async snapshot(userId: string): Promise<BriefSnapshot> {
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const held = await this.deps.insights.openPositions(userId).catch(() => [] as HeldPosition[]);
    const positions: BriefPosition[] = [];
    for (const h of held) {
      const pt = await this.deps.feed.point(h.pos.market).catch(() => null);
      const thesis = await loadThesis(db, h.rowId).catch(() => null);
      const plan = thesis && pt ? planStatuses(thesis, view(h), { ...pt, price: h.pos.markPrice ?? pt.price }, now) : [];
      positions.push({
        id: h.externalId,
        market: h.pos.market,
        side: h.pos.side,
        price: h.pos.markPrice ?? pt?.price ?? null,
        liq_distance_pct: h.pos.liqDistancePct ?? null,
        funding_paid_usd: fin(h.pos.fundingPaidUsd) ? h.pos.fundingPaidUsd : null,
        plan_met: plan.filter((x) => x.status === 'met').map((x) => x.label),
      });
    }
    const value = this.deps.venueAlways ? null : await this.deps.paper.accountFor(userId).then((a) => a.collateralUsd).catch(() => null);
    return { at: now.toISOString(), value_usd: fin(value) ? Math.round(value * 100) / 100 : null, positions };
  }

  async brief(userId: string, opts: { tzOffsetMin?: number; reveal?: boolean } = {}): Promise<Brief> {
    const db = this.deps.db.asUser(userId);
    const now = this.deps.now();
    const [settings, seen, after] = await Promise.all([
      loadSettings(db, userId),
      db.query<{ seen_at: unknown; snapshot: BriefSnapshot }>(`select seen_at, snapshot from app_opens where user_id = $1`, [userId]),
      this.snapshot(userId),
    ]);
    const level = effectiveLevel(settings.hide_pnl, { reveal: opts.reveal });
    const row = seen.rows[0];
    const before = row ? { ...row.snapshot, at: iso(row.seen_at)!, positions: row.snapshot.positions ?? [], value_usd: row.snapshot.value_usd ?? null } : null;
    let opened: Array<{ market: string; side: Side }> = [];
    let closed: Array<{ market: string; side: Side; liquidated: boolean }> = [];
    let fired: Array<{ summary: string }> = [];
    if (before) {
      const moved = await db.query<{ market: string; side: Side; status: string; opened_at: unknown; closed_at: unknown; close_reason: string | null }>(
        `select market, side, status, opened_at, closed_at, close_reason from positions where user_id = $1 and (opened_at > $2 or closed_at > $2) order by coalesce(closed_at, opened_at)`,
        [userId, before.at],
      );
      const t0 = new Date(before.at).getTime();
      for (const m of moved.rows) {
        const o = iso(m.opened_at);
        const c = iso(m.closed_at);
        if (o && new Date(o).getTime() > t0) opened.push({ market: m.market, side: m.side });
        if (m.status !== 'open' && c && new Date(c).getTime() > t0) closed.push({ market: m.market, side: m.side, liquidated: m.status === 'liquidated' || m.close_reason === 'liquidation' });
      }
      // A position opened and closed in between is told once, as closed.
      opened = opened.filter((o) => !closed.some((c) => c.market === o.market && c.side === o.side));
      const w = await db.query<{ summary: string }>(`select summary from watches where user_id = $1 and last_fired_at > $2 order by last_fired_at`, [userId, before.at]);
      fired = settings.agent_enabled ? w.rows : [];
    }
    return buildBrief({
      now,
      tzOffsetMin: opts.tzOffsetMin ?? 0,
      before,
      after,
      opened,
      closed,
      fired,
      hidePnl: level !== 'show',
      hideAll: level === 'all',
    });
  }

  /** Store now as the trader's last open, with the figures the next brief compares against. */
  async briefSeen(userId: string): Promise<void> {
    const snap = await this.snapshot(userId);
    await this.deps.db
      .asUser(userId)
      .query(
        `insert into app_opens (user_id, seen_at, snapshot) values ($1, $2, $3)
         on conflict (user_id) do update set seen_at = excluded.seen_at, snapshot = excluded.snapshot`,
        [userId, snap.at, JSON.stringify(snap)],
      );
  }
}

