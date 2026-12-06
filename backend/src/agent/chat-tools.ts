/**
 * Read-only tools the chat agent has on top of the alert tools: every market at once, one market
 * in depth, the recent price path, the practice account, closed trades and scenario maths.
 *
 * Nothing here can trade. Profit and loss figures come back null when the trader hides them, and
 * every number comes from the feed, the market module or the paper maths (no second formula).
 */
import type { Db } from '../db/index.js';
import { ASSETS, findAsset } from '../market/assets.js';
import { CANDLE_INTERVALS, type Candle, type CandleInterval, type MarketSummary } from '../market/dto.js';
import { chartRange } from './insights.js';
import type { MarketService } from '../market/service.js';
import { COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS, type MarketFeed } from '../perps/feed.js';
import type { PaperAdapter, PaperPosition } from '../perps/paper/adapter.js';
import { isLiquidatable, liqDistancePct, pricePnl } from '../perps/paper/math.js';
import type { Side } from '../perps/types.js';
import { isUuid, livePosition, livePositions, type VenueReader } from './live.js';
import { planScore } from './portfolio.js';
import { describeInvalidation } from './templates.js';
import { loadThesis } from './thesis.js';
import { historyStats } from './tools.js';
import { TradeRecordService } from '../record/service.js';

export interface ChatToolDeps {
  db: Db;
  feed: MarketFeed;
  market: MarketService;
  paper: PaperAdapter;
  now: () => Date;
  venue?: VenueReader;
  venueAlways?: boolean;
  /** The trade record (closed trades of both accounts, playbooks, debriefs). */
  record?: TradeRecordService;
}

/** The record the tools read: the service's own, or one over the same database without venue reads. */
const recordOf = (deps: ChatToolDeps) => deps.record ?? new TradeRecordService({ db: deps.db, now: deps.now });

export interface HideOpts {
  /** Profit and loss figures come back null. */
  hidePnl: boolean;
  /** Account money (value, margin, available) comes back null too (hide_pnl = all). */
  hideAll: boolean;
}

const r = (x: number | null | undefined, dp = 4) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(dp)));
/** Prices keep six significant figures so sub-cent coins (BONK) stay readable. */
const px = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toPrecision(6)));

function symbolOf(input: unknown): string {
  const a = findAsset(String(input ?? ''));
  if (!a) throw new Error(`unknown market "${String(input ?? '')}"; use a ticker from list_markets`);
  return a.symbol;
}

// ---------------------------------------------------------------- quotes

export interface MarketQuote {
  symbol: string;
  name: string;
  price_usd: number | null;
  change_24h_pct: number | null;
  /** Percent per hour, positive means longs pay shorts. */
  funding_rate_pct_per_hour: number | null;
  funding_source: string | null;
}

/** CoinGecko cross-venue funding is per venue interval (mostly 8 hours): normalized to per hour like the feed. */
const perHour = (pctPerInterval: number | null | undefined) =>
  pctPerInterval === null || pctPerInterval === undefined ? null : pctPerInterval / COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS;

/**
 * Price, 24h change and funding for one market. The feed is the source trades are valued at, so
 * it wins; the market list (CoinGecko) fills in when the feed has no point for the market.
 */
export async function marketQuote(deps: Pick<ChatToolDeps, 'feed' | 'market'>, symbol: string, summary?: MarketSummary | null): Promise<MarketQuote | null> {
  const asset = findAsset(symbol);
  if (!asset) return null;
  const point = await deps.feed.point(asset.symbol).catch(() => null);
  if (point) {
    return {
      symbol: asset.symbol,
      name: asset.name,
      price_usd: px(point.price),
      change_24h_pct: r(point.change24hPct, 3),
      funding_rate_pct_per_hour: r(point.fundingRatePctPerHour, 6),
      funding_source: point.fundingSource,
    };
  }
  const s = summary ?? (await deps.market.listMarkets().catch(() => null))?.markets.find((m) => m.symbol === asset.symbol) ?? null;
  if (!s) return { symbol: asset.symbol, name: asset.name, price_usd: null, change_24h_pct: null, funding_rate_pct_per_hour: null, funding_source: null };
  const venueHourly = s.venue ? s.venue.funding_rate_pct / s.venue.funding_interval_hours : null;
  return {
    symbol: asset.symbol,
    name: asset.name,
    price_usd: px(s.price_usd),
    change_24h_pct: r(s.change_24h_pct, 3),
    funding_rate_pct_per_hour: r(venueHourly ?? perHour(s.funding_rate_pct), 6),
    funding_source: venueHourly !== null ? 'phoenix' : s.funding_rate_pct !== null ? 'coingecko' : null,
  };
}

// ---------------------------------------------------------------- list_markets

const SORTS = ['change_24h', 'abs_change_24h', 'funding', 'market_cap', 'unusual_move'] as const;
type Sort = (typeof SORTS)[number];

export async function listMarketsTool(deps: ChatToolDeps, input: Record<string, unknown>) {
  const list = await deps.market.listMarkets().catch(() => null);
  const bySymbol = new Map((list?.markets ?? []).map((m) => [m.symbol, m]));
  const rows: Array<{
    symbol: string;
    name: string;
    price_usd: number | null;
    change_24h_pct: number | null;
    funding_rate_pct_per_hour: number | null;
    typical_daily_move_pct: number | null;
    move_24h_in_typical_moves: number | null;
    move_24h_unusual: boolean | null;
    market_cap_usd: number | null;
    market_cap_rank: number | null;
    open_interest_change_24h_pct: number | null;
    live_tradable: boolean;
  }> = [];
  for (const a of ASSETS) {
    const s = bySymbol.get(a.symbol) ?? null;
    const q = await marketQuote(deps, a.symbol, s);
    const typical = s?.typical_daily_move_pct ?? null;
    rows.push({
      symbol: a.symbol,
      name: a.name,
      price_usd: q?.price_usd ?? null,
      change_24h_pct: q?.change_24h_pct ?? null,
      funding_rate_pct_per_hour: q?.funding_rate_pct_per_hour ?? null,
      typical_daily_move_pct: r(typical, 3),
      move_24h_in_typical_moves: q?.change_24h_pct !== null && q?.change_24h_pct !== undefined && typical ? r(q.change_24h_pct / typical, 2) : null,
      move_24h_unusual: s?.move_24h_abnormal ?? null,
      market_cap_usd: r(s?.facts?.market_cap_usd ?? null, 0),
      market_cap_rank: s?.facts?.market_cap_rank ?? null,
      open_interest_change_24h_pct: r(s?.open_interest_change_24h_pct ?? null, 2),
      live_tradable: s?.live_tradable ?? false,
    });
  }
  const sort = (SORTS as readonly string[]).includes(String(input.sort_by)) ? (input.sort_by as Sort) : null;
  const key = (x: (typeof rows)[number]): number | null =>
    sort === 'change_24h'
      ? x.change_24h_pct
      : sort === 'abs_change_24h'
        ? x.change_24h_pct === null
          ? null
          : Math.abs(x.change_24h_pct)
        : sort === 'funding'
          ? x.funding_rate_pct_per_hour
          : sort === 'market_cap'
            ? x.market_cap_usd
            : sort === 'unusual_move'
              ? x.move_24h_in_typical_moves === null
                ? null
                : Math.abs(x.move_24h_in_typical_moves)
              : null;
  if (sort) rows.sort((a, b) => (key(b) ?? -Infinity) - (key(a) ?? -Infinity));
  const limit = Math.min(ASSETS.length, Math.max(1, Math.floor(Number(input.limit ?? ASSETS.length)) || ASSETS.length));
  return {
    markets: rows.slice(0, limit),
    sorted_by: sort ? `${sort} (largest first)` : null,
    units: {
      funding_rate_pct_per_hour: 'percent per hour; positive means longs pay shorts',
      typical_daily_move_pct: 'median absolute daily move over the last year',
      live_tradable: 'false means practice (paper) trading only',
    },
    source: 'sine price feed and CoinGecko (market cap, typical moves)',
  };
}

// ---------------------------------------------------------------- get_market_detail

export async function marketDetailTool(deps: ChatToolDeps, input: Record<string, unknown>) {
  const symbol = symbolOf(input.market);
  const d = await deps.market.getMarket(symbol);
  const q = await marketQuote(deps, symbol);
  const change = q?.change_24h_pct ?? d.price.change_24h_pct ?? null;
  const hist = await historyStats(deps, symbol, change);
  const vol = d.volatility;
  const typical = vol.typical_daily_move_pct;
  const venue = d.venue;
  return {
    symbol,
    name: d.name,
    live_tradable: d.live_tradable,
    price_usd: q?.price_usd ?? px(d.price.usd),
    change_24h_pct: change,
    high_24h_usd: px(d.facts?.high_24h_usd),
    low_24h_usd: px(d.facts?.low_24h_usd),
    market_cap_usd: r(d.facts?.market_cap_usd ?? null, 0),
    market_cap_rank: d.facts?.market_cap_rank ?? null,
    all_time_high_usd: px(d.facts?.ath_usd),
    distance_from_all_time_high_pct: r(d.facts?.ath_change_pct ?? null, 2),
    circulating_supply: r(d.facts?.circulating_supply ?? null, 0),
    fully_diluted_valuation_usd: r(d.facts?.fully_diluted_valuation_usd ?? null, 0),
    spot_volume_24h_usd: r(d.price.volume_24h_usd ?? d.facts?.volume_24h_usd ?? null, 0),
    open_interest: d.open_interest
      ? { usd: r(d.open_interest.usd, 0), change_1h_pct: r(d.open_interest.change_1h_pct, 2), change_24h_pct: r(d.open_interest.change_24h_pct, 2), sharp_change: d.open_interest.sharp }
      : null,
    volatility: {
      typical_daily_move_pct: r(typical, 3),
      daily_move_stdev_pct: hist.daily_move_stdev_pct,
      realized_annualized_pct: vol.realized.map((x) => ({ window_days: x.window_days, pct: r(x.annualized_pct, 1) })),
      largest_daily_up_pct: r(vol.daily_moves.largest_up_pct, 2),
      largest_daily_down_pct: r(vol.daily_moves.largest_down_pct, 2),
      max_drawdown_365d_pct: r(vol.drawdown.max_drawdown_pct, 2),
      current_drawdown_from_365d_high_pct: r(vol.drawdown.current_drawdown_pct, 2),
    },
    move_24h: {
      change_pct: change,
      in_typical_daily_moves: change !== null && typical ? r(change / typical, 2) : null,
      in_stdevs: hist.move_in_stdevs,
      how_often: hist.frequency?.sentence ?? null,
      once_every_days: hist.frequency?.once_every_days ?? null,
    },
    funding: {
      rate_pct_per_hour: q?.funding_rate_pct_per_hour ?? null,
      rate_source: q?.funding_source ?? null,
      percentile_30d: r(d.funding?.percentile_30d.value ?? null, 1),
      venue: venue
        ? {
            name: 'Phoenix',
            rate_pct_per_hour: r(venue.funding_rate_pct / venue.funding_interval_hours, 6),
            rate_annualized_pct: r(venue.funding_rate_annualized_pct, 2),
            next_funding_at: venue.next_funding_at,
            open_interest_usd: r(venue.open_interest_usd, 0),
            volume_24h_usd: r(venue.volume_24h_usd, 0),
          }
        : null,
      cross_venue: d.funding
        ? {
            unit: 'percent per each venue interval (most venues fund every 8 hours)',
            venues: d.funding.cross_venue.venues,
            min_pct: r(d.funding.cross_venue.min_pct, 5),
            median_pct: r(d.funding.cross_venue.median_pct, 5),
            max_pct: r(d.funding.cross_venue.max_pct, 5),
          }
        : null,
    },
    top_venues: d.venues.slice(0, 3).map((v) => ({
      exchange: v.exchange,
      funding_rate_pct: r(v.funding_rate_pct, 5),
      open_interest_usd: r(v.open_interest_usd, 0),
      volume_24h_usd: r(v.volume_24h_usd, 0),
    })),
    max_leverage: { practice: deps.paper.config.maxLeverage, live: venue?.max_leverage ?? null },
    warnings: d.warnings,
    source: 'sine price feed, CoinGecko market data and the live venue (Phoenix)',
  };
}

// ---------------------------------------------------------------- get_price_path

const HOUR = 3600;
const WINDOWS: Array<{ key: string; s: number; candles: 'h' | 'd' }> = [
  { key: '1h', s: HOUR, candles: 'h' },
  { key: '4h', s: 4 * HOUR, candles: 'h' },
  { key: '24h', s: 24 * HOUR, candles: 'h' },
  { key: '7d', s: 7 * 24 * HOUR, candles: 'h' },
  { key: '30d', s: 30 * 24 * HOUR, candles: 'd' },
];

/** Change, high and low over the last `seconds` of a candle series (oldest first). null when history does not reach back. */
export function windowSummary(candles: Candle[], intervalS: number, seconds: number) {
  const last = candles[candles.length - 1];
  if (!last) return null;
  const end = last.t_unix + intervalS;
  const start = end - seconds;
  if (candles[0]!.t_unix > start) return null;
  const inside = candles.filter((c) => c.t_unix >= start);
  const first = inside[0];
  if (!first) return null;
  return {
    change_pct: r(((last.c - first.o) / first.o) * 100, 2),
    high_usd: px(Math.max(...inside.map((c) => c.h))),
    low_usd: px(Math.min(...inside.map((c) => c.l))),
  };
}

/** At most n points, evenly spaced, always keeping the newest. */
export function downsample<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  const out: T[] = [];
  const step = (xs.length - 1) / (n - 1);
  for (let i = 0; i < n; i++) out.push(xs[Math.round(i * step)]!);
  return out;
}

export async function pricePathTool(deps: ChatToolDeps, input: Record<string, unknown>) {
  const symbol = symbolOf(input.market);
  const series = ['24h', '7d', '30d'].includes(String(input.series)) ? String(input.series) : '24h';
  const [hourly, daily] = await Promise.all([deps.market.candles(symbol, '1h', 200), deps.market.candles(symbol, '1d', 60)]);
  const windows: Record<string, ReturnType<typeof windowSummary>> = {};
  for (const w of WINDOWS) {
    const src = w.candles === 'h' ? hourly : daily;
    windows[w.key] = windowSummary(src.candles, src.interval_s, w.s);
  }
  const src = series === '30d' ? daily : hourly;
  const span = series === '24h' ? 24 * HOUR : series === '7d' ? 7 * 24 * HOUR : 30 * 24 * HOUR;
  const lastT = src.candles[src.candles.length - 1]?.t_unix ?? 0;
  const inSpan = src.candles.filter((c) => c.t_unix > lastT + src.interval_s - span - 1);
  const q = await marketQuote(deps, symbol);
  return {
    symbol,
    current_price_usd: q?.price_usd ?? null,
    last_candle_at: src.candles[src.candles.length - 1]?.t ?? null,
    windows,
    series: {
      span: series,
      interval: series === '30d' ? '1d' : '1h',
      points: downsample(inSpan, 24).map((c) => ({ t: c.t, close_usd: px(c.c) })),
    },
    note: `Path from trades in the ${hourly.pool.pair} pool on ${hourly.pool.dex}; it can differ slightly from the quoted price. A null window means the history does not reach back that far.`,
  };
}

// ---------------------------------------------------------------- get_chart_range

/** The candles of a selected chart range as figures (the trader asked about part of the chart). */
export async function chartRangeTool(deps: Pick<ChatToolDeps, 'market'>, input: Record<string, unknown>) {
  const symbol = symbolOf(input.market);
  const interval = String(input.interval ?? '');
  if (!(CANDLE_INTERVALS as readonly string[]).includes(interval)) throw new Error(`interval must be one of ${CANDLE_INTERVALS.join(', ')}`);
  const from = new Date(String(input.from ?? ''));
  const to = new Date(String(input.to ?? ''));
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error('from and to must be ISO 8601 times');
  if (from.getTime() > to.getTime()) throw new Error('from must be before to');
  const k = await deps.market.candles(symbol, interval as CandleInterval, 200);
  const range = chartRange(k.candles, k.interval_s, from, to);
  return {
    market: symbol,
    interval,
    from: from.toISOString(),
    to: to.toISOString(),
    ...range,
    source: `Candles from trades in the ${k.pool.pair} pool on ${k.pool.dex}; they can differ slightly from the quoted price.`,
    not_in_this_data: 'Why price moved: news, liquidations, orders on other venues and who traded are not in the candles.',
  };
}

// ---------------------------------------------------------------- get_account

export async function accountTool(deps: ChatToolDeps, userId: string, hide: HideOpts) {
  const a = await deps.paper.accountFor(userId);
  const open = await deps.paper.listPositions(userId, 'open');
  const score = await planScore(deps.db.asUser(userId), userId, deps.now());
  const money = (x: number | null | undefined) => (hide.hideAll ? null : r(x, 2));
  const pnl = (x: number | null | undefined) => (hide.hidePnl ? null : r(x, 2));
  const total = a.collateralUsd - a.startingBalanceUsd;
  const live = await livePositions(deps, userId);
  let liveAccount: Record<string, unknown> | null = null;
  if (live.read && live.wallet) {
    const state = live.error || !deps.venue?.accountState ? null : await deps.venue.accountState(live.wallet).catch(() => null);
    const sum = (f: (p: (typeof live.positions)[number]) => number | null) => live.positions.reduce((t, p) => t + (f(p) ?? 0), 0);
    liveAccount = live.error
      ? { venue: 'Phoenix', note: 'The live account could not be read just now.' }
      : {
          venue: 'Phoenix',
          real_funds: true,
          open_positions: live.positions.length,
          available_to_trade_usd: state ? money(state.freeCollateralUsd) : null,
          margin_in_use_usd: money(sum((p) => p.collateralUsd)),
          position_value_usd: money(sum((p) => (p.markPrice ?? p.entryPrice) * p.size)),
          open_pnl_usd: pnl(sum((p) => p.unrealizedPnlUsd)),
          margin_health: live.positions.length ? r(Math.min(...live.positions.map((p) => p.marginHealth ?? 1)), 3) : null,
        };
  }
  return {
    account: 'practice',
    live_account: liveAccount,
    account_value_usd: money(a.collateralUsd),
    available_to_trade_usd: money(a.freeCollateralUsd),
    margin_in_use_usd: money(a.marginUsedUsd),
    open_positions: open.length,
    margin_health: r(a.health, 3),
    open_pnl_usd: pnl(a.unrealizedPnlUsd ?? null),
    total_pnl_since_start_usd: pnl(total),
    total_pnl_since_start_pct: hide.hidePnl || !a.startingBalanceUsd ? null : r((total / a.startingBalanceUsd) * 100, 2),
    plan_score: score,
    pnl_hidden: hide.hidePnl,
  };
}

// ---------------------------------------------------------------- get_trade_history

export async function tradeHistoryTool(deps: ChatToolDeps, userId: string, input: Record<string, unknown>, hide: HideOpts) {
  const limit = Math.min(20, Math.max(1, Math.floor(Number(input.limit ?? 5)) || 5));
  const record = recordOf(deps);
  await record.refresh(userId, { waitMs: 3000 });
  const db = deps.db.asUser(userId);
  const closed = await record.closed(userId, { limit });
  const ids = closed.map((p) => p.id);
  const followed = new Map<string, boolean | null>();
  if (ids.length) {
    const { rows } = await db.query<{ position_id: string; followed_plan: boolean | null }>(
      `select distinct on (position_id) position_id, followed_plan from decisions
       where user_id = $1 and position_id = any($2) and action in ('close', 'reduce') order by position_id, created_at desc`,
      [userId, ids],
    );
    for (const x of rows) followed.set(String(x.position_id), x.followed_plan);
  }
  const books = new Map((await record.playbooks(userId, { includeArchived: true })).map((b) => [b.id, b.name]));
  const trades = closed.map((p) => {
    const move = p.exit_price !== null ? ((p.exit_price - p.entry_price) / p.entry_price) * 100 : null;
    const money = (x: number | null) => (hide.hidePnl ? null : r(x, 2));
    return {
      position_id: p.id,
      account: p.account,
      market: p.market,
      side: p.side,
      leverage: r(p.max_leverage ?? p.leverage, 2),
      opened_at: p.opened_at,
      closed_at: p.closed_at,
      held_hours: r(p.held_ms / 3600_000, 1),
      closed_by: p.liquidated ? 'liquidation' : p.closed_via === 'outside' ? 'you, outside sine' : 'you',
      entry_price: px(p.entry_price),
      exit_price: px(p.exit_price),
      price_move_entry_to_exit_pct: r(move, 2),
      move_for_the_position_pct: move === null ? null : r(move * (p.side === 'long' ? 1 : -1), 2),
      had_plan: p.had_plan,
      playbook: p.playbook_id ? (books.get(p.playbook_id) ?? null) : null,
      plan_followed: p.had_plan ? (followed.get(p.id) ?? null) : null,
      result_quality: p.result_quality,
      realized_pnl_usd: money(p.realized_pnl_usd),
      fees_usd: money(p.fees_usd),
      funding_paid_usd: money(p.funding_usd),
    };
  });
  return {
    trades,
    count: trades.length,
    pnl_hidden: hide.hidePnl,
    note: 'Practice and live closed trades. realized_pnl_usd is after fees and funding when result_quality is exact; with estimate it is the price result sine worked out (fees and funding unknown) and must be called an estimate.',
  };
}

// ---------------------------------------------------------------- get_playbook_results and get_debrief

export async function playbookResultsTool(deps: ChatToolDeps, userId: string, input: Record<string, unknown>, hide: HideOpts) {
  const record = recordOf(deps);
  const days = typeof input.days === 'number' && input.days >= 1 ? Math.min(3650, Math.floor(input.days)) : null;
  await record.refresh(userId, { waitMs: 3000 });
  const res = await record.results(userId, days);
  return hide.hidePnl ? { ...res, rows: res.rows.map((x) => ({ ...x, net_usd: null })), hidden: true } : res;
}

export async function debriefTool(deps: ChatToolDeps, userId: string, input: Record<string, unknown>, hide: HideOpts) {
  const record = recordOf(deps);
  let id = String(input.position_id ?? '');
  if (!id) {
    const last = await record.closed(userId, { limit: 1 });
    if (!last[0]) return { error: 'no closed trades yet' };
    id = last[0].id;
  }
  const d = await record.debrief(userId, id);
  if (!d) return { error: 'closed position not found (use a position_id from get_trade_history)' };
  if (!hide.hidePnl) return d;
  return { ...d, net_usd: null, gross_usd: null, fees_usd: null, funding_usd: null, hidden: true };
}

// ---------------------------------------------------------------- what_if

function hypotheticalPrice(input: Record<string, unknown>, current: number): number {
  if (typeof input.price === 'number' && input.price > 0) return input.price;
  if (typeof input.move_pct === 'number' && Number.isFinite(input.move_pct)) return current * (1 + input.move_pct / 100);
  return current;
}

function hasScenario(input: Record<string, unknown>) {
  return (typeof input.price === 'number' && input.price > 0) || typeof input.move_pct === 'number';
}

async function whatIfPosition(deps: ChatToolDeps, userId: string, input: Record<string, unknown>, hide: HideOpts) {
  const id = String(input.position_id ?? '');
  const pos: PaperPosition | null = (isUuid(id) ? await deps.paper.getPosition(userId, id) : null) ?? (await livePosition(deps, userId, id));
  if (!pos || pos.status !== 'open' || pos.markPrice === null) return { error: 'open position not found' };
  const current = pos.markPrice;
  const price = hypotheticalPrice(input, current);
  const liq = pos.liqPrice;
  const liquidated = liq !== null && isLiquidatable(pos.side, price, liq);
  const plan = await loadThesis(deps.db.asUser(userId), pos.id);
  const lines = (plan?.invalidations ?? [])
    .filter((i) => i.type === 'price_level' && i.status === 'active')
    .map((i) => {
      const level = Number(i.params.price);
      const below = i.params.direction === 'below';
      return {
        line: describeInvalidation(i, pos.market),
        level_usd: px(level),
        distance_at_price_pct: r((Math.abs(price - level) / price) * 100, 2),
        reached_at_price: below ? price <= level : price >= level,
      };
    });
  const pnl = liquidated ? -pos.collateralUsd : pricePnl(pos.side, pos.entryPrice, pos.size, price);
  return {
    mode: 'position',
    position_id: pos.id,
    market: pos.market,
    side: pos.side,
    leverage: r(pos.leverage, 2),
    current_price_usd: px(current),
    price_usd: px(price),
    move_from_current_pct: r(((price - current) / current) * 100, 2),
    move_from_entry_pct: r(((price - pos.entryPrice) / pos.entryPrice) * 100, 2),
    liquidation_price_usd: px(liq),
    liquidation_distance_at_price_pct: liq === null ? null : r(liqDistancePct(pos.side, price, liq), 2),
    liquidated_at_price: liquidated,
    plan_lines: lines,
    target:
      plan?.target != null
        ? { level_usd: px(plan.target), distance_at_price_pct: r((Math.abs(price - plan.target) / price) * 100, 2) }
        : null,
    has_plan: plan !== null,
    pnl_at_price_usd: hide.hidePnl ? null : r(pnl, 2),
    pnl_at_price_pct_of_margin: hide.hidePnl || !pos.collateralUsd ? null : r((pnl / pos.collateralUsd) * 100, 2),
    note: liquidated ? 'The position would be liquidated before reaching this price; the margin on it would be gone.' : 'Price math only; funding and fees after now are not included.',
    pnl_hidden: hide.hidePnl,
  };
}

async function whatIfNew(deps: ChatToolDeps, input: Record<string, unknown>, hide: HideOpts) {
  const symbol = symbolOf(input.market);
  const side: Side = input.side === 'short' ? 'short' : 'long';
  if (input.side !== 'long' && input.side !== 'short') return { error: 'side must be long or short' };
  const leverage = Number(input.leverage);
  const margin = Number(input.margin_usd);
  const max = deps.paper.config.maxLeverage;
  if (!(leverage >= 1 && leverage <= max)) return { error: `leverage must be between 1 and ${max}` };
  if (!(margin >= deps.paper.config.minCollateralUsd)) return { error: `margin_usd must be at least ${deps.paper.config.minCollateralUsd}` };
  // The paper adapter's own quote: same fill, size and liquidation maths as a real practice order.
  const quote = await deps.paper.quoteOrder({ wallet: '', market: symbol, side, collateralUsd: margin, leverage });
  const point = await deps.feed.point(symbol).catch(() => null);
  const mark = point?.price ?? quote.estFillPrice;
  const dist = liqDistancePct(side, mark, quote.liqPrice);
  const hist = await historyStats(deps, symbol, null);
  const typical = hist.typical_daily_move_pct ?? hist.daily_move_stdev_pct;
  const fundingHourly = point?.fundingRatePctPerHour ?? null;
  // Positive funding: longs pay shorts. Cost per day for this side; negative means it would receive.
  const fundingPerDay = fundingHourly === null ? null : (quote.notionalUsd * fundingHourly * 24 * (side === 'long' ? 1 : -1)) / 100;
  let scenario: Record<string, unknown> | null = null;
  if (hasScenario(input)) {
    const price = hypotheticalPrice(input, mark);
    const liquidated = isLiquidatable(side, price, quote.liqPrice);
    const pnl = liquidated ? -margin : pricePnl(side, quote.estFillPrice, quote.sizeBase, price);
    scenario = {
      price_usd: px(price),
      move_from_current_pct: r(((price - mark) / mark) * 100, 2),
      liquidated_at_price: liquidated,
      liquidation_distance_at_price_pct: r(liqDistancePct(side, price, quote.liqPrice), 2),
      pnl_at_price_usd: hide.hidePnl ? null : r(pnl, 2),
      pnl_at_price_pct_of_margin: hide.hidePnl ? null : r((pnl / margin) * 100, 2),
    };
  }
  return {
    mode: 'new_position',
    market: symbol,
    side,
    leverage,
    margin_usd: r(margin, 2),
    current_price_usd: px(mark),
    est_fill_price_usd: px(quote.estFillPrice),
    size: r(quote.sizeBase, 6),
    position_value_usd: r(quote.notionalUsd, 2),
    fee_to_open_usd: r(quote.feesUsd, 4),
    liquidation_price_usd: px(quote.liqPrice),
    liquidation_distance_pct: r(dist, 2),
    liquidation_distance_in_typical_daily_moves: typical ? r(dist / typical, 2) : null,
    typical_daily_move_pct: typical,
    funding_rate_pct_per_hour: r(fundingHourly, 6),
    funding_cost_per_day_usd: r(fundingPerDay, 4),
    funding_note: 'Positive cost means this side pays funding at the current rate; negative means it receives. The rate changes every hour.',
    at_price: scenario,
    pnl_hidden: hide.hidePnl,
    note: 'Practice-venue math (sine paper adapter). Hypothetical only; nothing is placed.',
  };
}

export async function whatIfTool(deps: ChatToolDeps, userId: string, input: Record<string, unknown>, hide: HideOpts) {
  if (input.position_id) return whatIfPosition(deps, userId, input, hide);
  if (input.market) return whatIfNew(deps, input, hide);
  return { error: 'give position_id (an open position) or market, side, leverage and margin_usd (a hypothetical one)' };
}
