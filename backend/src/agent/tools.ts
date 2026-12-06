/**
 * The agent's tools. Read-only market and position data plus the user's own memory. There are
 * no trading tools: the agent cannot quote, build, sign, send or close anything.
 *
 * A ToolSession runs tools for one user and records every call and result; that record is
 * stored as the evidence of the message it produced.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { Db } from '../db/index.js';
import { iso } from '../db/index.js';
import type { MarketService } from '../market/service.js';
import type { MarketPulse, PulseService } from '../market/pulse-service.js';
import { describeMoveFrequency, moveFrequency } from '../market/stats.js';
import type { MarketFeed } from '../perps/feed.js';
import type { PaperAdapter } from '../perps/paper/adapter.js';
import { InsightService } from './insight-service.js';
import { accountTool, chartRangeTool, debriefTool, listMarketsTool, marketDetailTool, playbookResultsTool, pricePathTool, tradeHistoryTool, whatIfTool } from './chat-tools.js';
import type { WatchService } from './watch-service.js';
import { HistoryService } from './history-service.js';
import type { TradeRecordService } from '../record/service.js';
import { isUuid, livePosition, livePositions, type VenueReader } from './live.js';
import { describeInvalidation } from './templates.js';
import { loadThesis } from './thesis.js';
import { CalcRequestSchema, CalcService } from './calc-service.js';
import { looksSecret, NOTES_IN_PROMPT } from './memory.js';
import { loadSettings } from './settings.js';
import type { OrderRequest, Quote } from '../perps/types.js';

export const TOOL_DEFS: Anthropic.Tool[] = [
  {
    name: 'get_price',
    description: 'Current price and rolling 24h change for a market, by ticker (for example SOL, BTC, ETH, JUP, BONK).',
    input_schema: { type: 'object', properties: { market: { type: 'string' } }, required: ['market'], additionalProperties: false },
  },
  {
    name: 'get_history_stats',
    description:
      "The market's own history: standard deviation of daily moves, typical daily move, how often a move of a given size happens, and 365-day max drawdown. Pass move_pct (negative for a drop) to get its frequency.",
    input_schema: {
      type: 'object',
      properties: { market: { type: 'string' }, move_pct: { type: 'number' } },
      required: ['market'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_funding_and_oi',
    description: 'Funding rate (percent per hour, positive means longs pay), its percentile in its own ~30-day history, and open-interest change.',
    input_schema: { type: 'object', properties: { market: { type: 'string' } }, required: ['market'], additionalProperties: false },
  },
  {
    name: 'get_news',
    description: 'Recent news for a market.',
    input_schema: { type: 'object', properties: { market: { type: 'string' } }, required: ['market'], additionalProperties: false },
  },
  {
    name: 'get_position',
    description: "One of the user's positions: side, size, entry, mark, leverage, P&L, liquidation price and distance.",
    input_schema: { type: 'object', properties: { position_id: { type: 'string' } }, required: ['position_id'], additionalProperties: false },
  },
  {
    name: 'get_thesis',
    description: "The user's own thesis for a position: reasoning in their words, horizon, target and invalidation conditions with status.",
    input_schema: { type: 'object', properties: { position_id: { type: 'string' } }, required: ['position_id'], additionalProperties: false },
  },
  {
    name: 'get_user_memory',
    description: "Short durable notes about the user (their own notes, things they asked you to remember, goals and preferences they stated) and the trading rules they set for themselves (null when not set).",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'write_user_memory',
    description: 'Save one short factual note about the user (key under 60 characters, value under 280). Only facts the user stated or patterns seen in their decisions.',
    input_schema: {
      type: 'object',
      properties: { key: { type: 'string' }, value: { type: 'string' } },
      required: ['key', 'value'],
      additionalProperties: false,
    },
  },
];

/** Extra tools offered in the chat only (alerts keep TOOL_DEFS). */
export const CHAT_TOOL_DEFS: Anthropic.Tool[] = [
  ...TOOL_DEFS,
  {
    name: 'list_positions',
    description:
      "The user's open positions on both accounts (account is 'live' for real funds on Phoenix, 'practice' for the practice account), each with its plan: side, leverage, entry, current price, move since entry, distance to liquidation, and the plan in their words with the lines they set (status and distance).",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_recent_alerts',
    description: "The agent's most recent alerts to the user (newest first), with kind, market and text.",
    input_schema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'list_markets',
    description:
      "Every market sine lists: price, 24h change, funding (percent per hour, positive means longs pay), typical daily move, today's move in typical daily moves, market cap and rank, and whether it can be traded live (false = practice only). Use it for what is moving, highest or lowest funding, and comparisons. sort_by: change_24h, abs_change_24h, funding, market_cap or unusual_move (largest first); limit cuts the list.",
    input_schema: {
      type: 'object',
      properties: {
        sort_by: { type: 'string', enum: ['change_24h', 'abs_change_24h', 'funding', 'market_cap', 'unusual_move'] },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_market_detail',
    description:
      "One market in depth: price, 24h high and low, market cap and rank, all-time high and distance from it, supply, volume, open interest and its change, volatility, typical daily move, how unusual today's move is, funding (venue rate and the cross-venue range), top venues and max leverage.",
    input_schema: { type: 'object', properties: { market: { type: 'string' } }, required: ['market'], additionalProperties: false },
  },
  {
    name: 'get_market_pulse',
    description:
      "What the market is doing, as facts with sources: where the 50 most profitable Hyperliquid traders of the last 30 days stand in this market (how many long, short or flat, dollars each side, size-weighted average entries, the five largest positions), recent taker buys and sells in Hyperliquid perp trades and in the market's DEX pool, the order book within 1% of price, and Hyperliquid funding and open interest. Blocks that could not be read are null with a note. Top traders can be wrong and can be hedged elsewhere.",
    input_schema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false },
  },
  {
    name: 'get_price_path',
    description:
      'Recent price path of a market from candles: change, high and low over 1h, 4h, 24h, 7d and 30d (null when history is short), and up to 24 closes over the chosen span (series: 24h, 7d or 30d) to describe the shape of the move.',
    input_schema: {
      type: 'object',
      properties: { market: { type: 'string' }, series: { type: 'string', enum: ['24h', '7d', '30d'] } },
      required: ['market'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_account',
    description: "The trader's accounts. Top level is the practice account; live_account is their real-funds account on Phoenix (null when they have none or it was not read). Practice: account value, available to trade, margin in use, number of open positions, margin health and their plan score (closes that followed their plan over 30 days).",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_trade_history',
    description:
      "The trader's most recent closed trades on both accounts (newest first, default 5, max 20): account (live or practice), market, side, leverage, how long it was held, whether they closed it (in sine or elsewhere) or it was liquidated, price move from entry to exit, plan and playbook, whether the plan was followed, the result after fees and funding with result_quality (exact, or an estimate sine worked out: say so), fees and funding (null when hidden or not known).",
    input_schema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'get_playbook_results',
    description:
      "Results of the trader's closed trades (both accounts) per playbook, then 'Own plan' (a written plan without a playbook) and 'No plan': trades, wins and win rate (null under 5 trades with a known result: say there are too few to tell), net result, average hold in hours, and whether any result is estimated. days limits to trades closed in the last N days. Quote the figures as given and add the note: past results, not a prediction.",
    input_schema: { type: 'object', properties: { days: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'get_debrief',
    description:
      "The debrief of one closed trade (position_id from get_trade_history; the most recent one when left out): result after fees and funding with its quality, fees, funding, how long it was held, entry and exit, the plan and playbook, a sentence comparing the plan with the close, observable process facts (kept true, false or null) and the trade's story as events (opened, added, reduced, alerts, plan changes, closed). Built in code; quote the figures as given, no score.",
    input_schema: { type: 'object', properties: { position_id: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'what_if',
    description:
      "Scenario math, no advice. For an open position: give position_id and a price or move_pct (from the current price) to get the distance to liquidation, the distance to each line in the plan, and profit or loss at that price (null when hidden). For a hypothetical new position: give market, side, leverage and margin_usd to get size, liquidation price, liquidation distance in percent and in typical daily moves, and funding cost per day at the current rate; add price or move_pct for the result at that price.",
    input_schema: {
      type: 'object',
      properties: {
        position_id: { type: 'string' },
        price: { type: 'number' },
        move_pct: { type: 'number' },
        market: { type: 'string' },
        side: { type: 'string', enum: ['long', 'short'] },
        leverage: { type: 'number' },
        margin_usd: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_overview',
    description:
      "The same overview the trader sees on the home screen, built in code: up to three items that matter now (position risk against their alert level, a line in their plan newly met, funding costs, exposure on one side or coin, a pattern counted from their own history) or quiet: true when nothing is material, plus everything the agent watches for them. Quote these figures as given.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_position_changes',
    description:
      "What changed in one open position since the trader last looked at it (price, P&L, liquidation distance, funding; only material changes, as shown on the position's screen), and the status of each part of its plan (met, not met, mixed, pending, manual). Quote these figures as given.",
    input_schema: { type: 'object', properties: { position_id: { type: 'string' } }, required: ['position_id'], additionalProperties: false },
  },
  {
    name: 'get_fingerprint',
    description:
      'How the trader trades, from their closed trades (practice and live) over a period: average hold, median leverage, most traded market, share with a plan, average win and loss, fees and funding, and up to four patterns, each with its sample. enough false: fewer than 8 closed trades with a known result, no figures. Quote as given.',
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'Period in days, 7 to 365; default 90' } }, additionalProperties: false },
  },
  {
    name: 'get_notable_markets',
    description:
      "Markets where something measurably unusual is happening now, by rules in code: funding at the edge of its own 30-day range, open interest moving 10% in a day while price is flat, a day's move of 2.5 typical moves or more, and the trader's own position inside their liquidation alert level. At most 4 (at most 2 about volatility in markets they do not hold), their markets first; [] is a valid answer. Facts, never picks.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'calculate',
    description:
      "Calculators, computed in code; never do this arithmetic yourself. The server shows the result as a table card under your answer. kind compare_leverage: market, side, margin_usd and up to 4 leverages (size, liquidation price, move to liquidation, a 1% and 5% move against, funding a day, fee to open at each). partial_close: position_id and close_pct (what remains: size, margin, liquidation price and distance, and the realized result of the part closed). funding_cost: position_id (or market, side, notional_usd) and hours (cost at the current rate and at the 30-day median; the rate changes every hour). stress: position_id for one position, or none for every open position at once, and optional moves_pct (default -10, -5, -2, 2, 5, 10 on the underlying): result and distance to liquidation after each move. summary is one sentence you may use.",
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['compare_leverage', 'partial_close', 'funding_cost', 'stress'] },
        market: { type: 'string' },
        side: { type: 'string', enum: ['long', 'short'] },
        margin_usd: { type: 'number' },
        leverages: { type: 'array', items: { type: 'number' } },
        position_id: { type: 'string' },
        close_pct: { type: 'number' },
        notional_usd: { type: 'number' },
        hours: { type: 'number' },
        moves_pct: { type: 'array', items: { type: 'number' } },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_chart_range',
    description:
      'Candles of one market between two times (ISO 8601): open, close, high, low, change, high-to-low range, volume, and how the range and volume compare with the 20 candles before it. interval: 1m, 5m, 15m, 1h, 4h or 1d.',
    input_schema: {
      type: 'object',
      properties: {
        market: { type: 'string' },
        interval: { type: 'string', enum: ['1m', '5m', '15m', '1h', '4h', '1d'] },
        from: { type: 'string' },
        to: { type: 'string' },
      },
      required: ['market', 'interval', 'from', 'to'],
      additionalProperties: false,
    },
  },
];

export interface ToolDeps {
  db: Db;
  feed: MarketFeed;
  market: MarketService;
  /** Market pulse (top traders, flow, book). Without it get_market_pulse says it is unavailable. */
  pulse?: PulseService;
  paper: PaperAdapter;
  now: () => Date;
  /** Read-only live venue (Phoenix). Without it the tools know the practice account only. */
  venue?: VenueReader;
  /** True when the service trades on the venue: every user's venue account is read. */
  venueAlways?: boolean;
  /** The trade record (closed trades of both accounts, playbooks, debriefs). */
  record?: TradeRecordService;
  /** The trader's watches (chat drafts one when asked to be told about something). */
  watches?: WatchService;
  /** Quotes from the venue the server trades on (the calculators); the practice venue's when not given. */
  quoteOrder?: (req: OrderRequest) => Promise<Quote>;
}

export interface ToolCallRecord {
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
  at: string;
}

const r = (x: number | null | undefined, dp = 4) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(dp)));

export class ToolSession {
  readonly calls: ToolCallRecord[] = [];
  private writes = 0;

  constructor(
    private readonly deps: ToolDeps,
    private readonly userId: string,
    /**
     * hidePnl: profit and loss figures come back as null (the user hides them).
     * hideAll: account money is null too (hide_pnl = all).
     */
    private readonly opts: { hidePnl?: boolean; hideAll?: boolean } = {},
  ) {}

  /** Run a tool and record it. Unknown tools and errors come back as {error}. */
  async run(name: string, input: Record<string, unknown>): Promise<unknown> {
    let output: unknown;
    try {
      output = await this.exec(name, input);
    } catch (err) {
      output = { error: (err as Error).message };
    }
    this.calls.push({ tool: name, input, output, at: this.deps.now().toISOString() });
    return output;
  }

  private insights() {
    return new InsightService(this.deps);
  }

  private historyService(): HistoryService | null {
    if (!this.deps.record) return null;
    return new HistoryService({ ...this.deps, record: this.deps.record, insights: this.insights() });
  }

  private hide() {
    return { hidePnl: Boolean(this.opts.hidePnl || this.opts.hideAll), hideAll: Boolean(this.opts.hideAll) };
  }

  private maskPnl(f: PositionFacts): PositionFacts {
    return this.opts.hidePnl ? { ...f, unrealized_pnl_usd: null, pnl_pct_of_collateral: null } : f;
  }

  private async exec(name: string, input: Record<string, unknown>): Promise<unknown> {
    const market = String(input.market ?? '').toUpperCase();
    switch (name) {
      case 'get_price': {
        const p = await this.deps.feed.point(market);
        return { market, price_usd: p.price, change_24h_pct: r(p.change24hPct, 3), at: p.at, source: 'coingecko /simple/price' };
      }
      case 'get_history_stats':
        return historyStats(this.deps, market, typeof input.move_pct === 'number' ? input.move_pct : null);
      case 'get_funding_and_oi': {
        const p = await this.deps.feed.point(market);
        return {
          market,
          funding_rate_pct_per_hour: r(p.fundingRatePctPerHour, 6),
          funding_rate_pct_per_8h: p.fundingRatePctPerHour === null ? null : r(p.fundingRatePctPerHour * 8, 5),
          funding_source: p.fundingSource,
          funding_percentile_30d: r(p.fundingPercentile, 1),
          oi_change_1h_pct: r(p.oiChange1hPct, 3),
          oi_change_24h_pct: r(p.oiChange24hPct, 3),
        };
      }
      case 'get_news':
        return { market, available: false, items: [], note: 'News is not connected in this build (CoinGecko /news is planned for a later milestone). Do not mention news.' };
      case 'get_position': {
        const id = String(input.position_id ?? '');
        const paper = isUuid(id) ? await this.deps.paper.getPosition(this.userId, id) : null;
        if (paper) return { ...this.maskPnl(positionFacts(paper)), account: 'practice' };
        const live = await livePosition(this.deps, this.userId, id);
        if (!live) return { error: 'position not found' };
        return { ...this.maskPnl(positionFacts(live)), account: 'live' };
      }
      case 'list_positions': {
        const db = this.deps.db.asUser(this.userId);
        const live = await livePositions(this.deps, this.userId);
        const liveIds = new Set(live.positions.map((p) => p.id));
        // Live positions first: they carry real funds.
        const open = [...live.positions, ...(await this.deps.paper.listPositions(this.userId, 'open'))];
        const out = [];
        for (const pos of open.slice(0, 25)) {
          const t = await loadThesis(db, pos.id);
          const f = this.maskPnl(positionFacts(pos));
          out.push({
            ...f,
            account: liveIds.has(pos.id) ? 'live' : 'practice',
            plan: t
              ? {
                  in_your_words: t.reasoning.length > 240 ? `${t.reasoning.slice(0, 237)}...` : t.reasoning,
                  horizon_ends_at: t.horizon_ends_at,
                  target: t.target,
                  lines: t.invalidations.map((i) => ({
                    description: describeInvalidation(i, pos.market),
                    status: i.status,
                    distance_pct:
                      i.type === 'price_level' && i.status === 'active' && pos.markPrice
                        ? r((Math.abs(pos.markPrice - Number(i.params.price)) / pos.markPrice) * 100, 2)
                        : null,
                  })),
                }
              : null,
          });
        }
        return {
          open_positions: out,
          count: open.length,
          pnl_hidden: Boolean(this.opts.hidePnl),
          ...(live.error ? { live_account_note: 'The live account on Phoenix could not be read just now, so live positions may be missing from this list. Say so if the trader asks about one.' } : {}),
        };
      }
      case 'get_recent_alerts': {
        const limit = Math.min(10, Math.max(1, Math.floor(Number(input.limit ?? 5)) || 5));
        const { rows } = await this.deps.db
          .asUser(this.userId)
          .query<{ kind: string; body: string; position_id: string | null; severity: string | null; created_at: unknown }>(
            `select kind, body, position_id, severity, created_at from agent_messages where user_id = $1 order by created_at desc limit $2`,
            [this.userId, limit],
          );
        return { alerts: rows.map((a) => ({ kind: a.kind, text: a.body, position_id: a.position_id, severity: a.severity, at: iso(a.created_at) })) };
      }
      case 'get_thesis': {
        let id = String(input.position_id ?? '');
        // A venue id (phoenix:0:SOL) resolves to the row the plan hangs off.
        if (!isUuid(id)) id = (await livePosition(this.deps, this.userId, id))?.id ?? '';
        const t = id ? await loadThesis(this.deps.db.asUser(this.userId), id) : null;
        if (!t) return { thesis: null, note: 'The user recorded no thesis for this position.' };
        return {
          reasoning_in_users_words: t.reasoning,
          horizon: t.horizon,
          horizon_ends_at: t.horizon_ends_at,
          target: t.target,
          invalidations: t.invalidations.map((i) => ({ type: i.type, params: i.params, status: i.status, hit_at: i.hit_at })),
        };
      }
      case 'get_user_memory': {
        const db = this.deps.db.asUser(this.userId);
        const { rows } = await db.query<{ key: string; value: string; source: string; updated_at: unknown }>(
          `select key, value, source, updated_at from user_memory where user_id = $1 order by updated_at desc limit $2`,
          [this.userId, NOTES_IN_PROMPT],
        );
        const rules = (await loadSettings(db, this.userId)).rules;
        return {
          // A note the trader wrote or asked you to remember carries no key of yours: it is in their words.
          notes: rows.map((x) => ({ ...(String(x.key).startsWith('note:') ? {} : { key: x.key }), value: x.value, from: x.source === 'chat' ? 'saved_by_you' : 'the_trader', updated_at: iso(x.updated_at) })),
          your_rules: { max_leverage: rules.max_leverage, max_margin_usd: rules.max_margin_usd, max_daily_loss_usd: rules.max_daily_loss_usd, note: 'Rules the trader set for themselves; null when not set. Reminders only, nothing is blocked.' },
        };
      }
      case 'write_user_memory': {
        if (++this.writes > 2) return { error: 'at most two memory writes per message' };
        const key = String(input.key ?? '').trim().slice(0, 60);
        const value = String(input.value ?? '').trim().slice(0, 280);
        if (!key || !value) return { error: 'key and value are required' };
        if (looksSecret(value)) return { error: 'not saved: sine never keeps keys, passwords or seed phrases' };
        await this.deps.db
          .asUser(this.userId)
          .query(
            `insert into user_memory (user_id, key, value, updated_at) values ($1, $2, $3, $4)
             on conflict (user_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
            [this.userId, key, value, this.deps.now().toISOString()],
          );
        return { saved: true, key };
      }
      case 'list_markets':
        return listMarketsTool(this.deps, input);
      case 'get_market_detail':
        return marketDetailTool(this.deps, input);
      case 'get_price_path':
        return pricePathTool(this.deps, input);
      case 'get_market_pulse': {
        if (!this.deps.pulse) return { error: 'market pulse is not available in this build' };
        return compactPulse(await this.deps.pulse.pulse(String(input.symbol ?? input.market ?? '')));
      }
      case 'get_account':
        return accountTool(this.deps, this.userId, this.hide());
      case 'get_trade_history':
        return tradeHistoryTool(this.deps, this.userId, input, this.hide());
      case 'what_if':
        return whatIfTool(this.deps, this.userId, input, this.hide());
      case 'get_playbook_results':
        return playbookResultsTool(this.deps, this.userId, input, this.hide());
      case 'get_debrief':
        return debriefTool(this.deps, this.userId, input, this.hide());
      case 'get_overview': {
        const { watching, ...o } = await this.insights().overview(this.userId);
        return { ...o, watching: watching.map((w) => ({ title: w.title, detail: w.detail })) };
      }
      case 'get_position_changes': {
        let id = String(input.position_id ?? '');
        // Live positions are listed under their row uuid; the changes are kept under the venue id.
        if (isUuid(id) && !(await this.deps.paper.getPosition(this.userId, id))) id = (await livePosition(this.deps, this.userId, id))?.venueId ?? id;
        return this.insights().changes(this.userId, id);
      }
      case 'get_chart_range':
        return chartRangeTool(this.deps, input);
      case 'calculate': {
        const parsed = CalcRequestSchema.safeParse(input);
        if (!parsed.success) return { error: `invalid calculate input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}` };
        const out = await new CalcService(this.deps).compute(this.userId, parsed.data);
        return { as_of: this.deps.now().toISOString(), ...out.table, summary: out.summary };
      }
      case 'get_fingerprint': {
        const h = this.historyService();
        if (!h) return { error: 'the trade record is not available' };
        const days = typeof input.days === 'number' ? input.days : undefined;
        const { hidden: _h, ...fp } = await h.fingerprint(this.userId, { days });
        return fp;
      }
      case 'get_notable_markets': {
        const h = this.historyService();
        if (!h) return { error: 'not available' };
        return h.notable(this.userId);
      }
      default:
        return { error: `unknown tool ${name}` };
    }
  }
}

/** The pulse for the model: same facts, top five traders, short labels instead of addresses. */
export function compactPulse(p: MarketPulse) {
  const t = p.top_traders;
  return {
    market: p.symbol,
    as_of: p.as_of,
    top_traders: t
      ? {
          source: 'Hyperliquid',
          positions_read_at: t.as_of,
          who: t.cohort_rule,
          cohort_size: t.cohort_size,
          long_count: t.long_count,
          short_count: t.short_count,
          flat_count: t.flat_count,
          long_usd: Math.round(t.long_usd),
          short_usd: Math.round(t.short_usd),
          long_share_pct: t.long_share_pct,
          avg_long_entry: t.avg_long_entry,
          avg_short_entry: t.avg_short_entry,
          largest: t.traders.slice(0, 5).map((x) => ({
            trader: x.label,
            cohort_rank: x.rank,
            side: x.side,
            size_usd: Math.round(x.size_usd),
            entry_price: x.entry_price,
            leverage: x.leverage,
            liquidation_price: x.liquidation_price,
            month_roi_pct: r(x.month_roi_pct, 1),
          })),
        }
      : null,
    // Fewer than 50 trades is not a read of flow; the model would quote it anyway.
    perp_flow: p.flow && p.flow.trades >= 50
      ? { source: 'Hyperliquid', last_minutes: p.flow.window_minutes, trades: p.flow.trades, buy_usd: Math.round(p.flow.buy_usd), sell_usd: Math.round(p.flow.sell_usd), buy_share_pct: p.flow.buy_share_pct }
      : null,
    dex_flow: p.spot_flow && p.spot_flow.trades >= 50
      ? { source: 'CoinGecko', pool: p.spot_flow.pool, last_minutes: p.spot_flow.window_minutes, trades: p.spot_flow.trades, buy_usd: Math.round(p.spot_flow.buy_usd), sell_usd: Math.round(p.spot_flow.sell_usd), buy_share_pct: p.spot_flow.buy_share_pct }
      : null,
    order_book: p.book ? { source: 'Hyperliquid', within_pct_of_price: p.book.within_pct, bid_usd: Math.round(p.book.bid_usd), ask_usd: Math.round(p.book.ask_usd), bid_share_pct: p.book.bid_share_pct, spread_bps: p.book.spread_bps } : null,
    hyperliquid_open_interest_usd: p.crowd ? Math.round(p.crowd.open_interest_usd) : null,
    reading: p.reading,
    notes: p.notes,
  };
}

export type PositionFacts = ReturnType<typeof positionFacts>;

export function positionFacts(pos: {
  id: string;
  market: string;
  side: string;
  size: number;
  entryPrice: number;
  markPrice: number | null;
  leverage: number;
  collateralUsd: number;
  unrealizedPnlUsd: number | null;
  liqPrice: number | null;
  liqDistancePct?: number | null;
  openedAt: string | null;
}) {
  const move = pos.markPrice !== null ? ((pos.markPrice - pos.entryPrice) / pos.entryPrice) * 100 : null;
  return {
    position_id: pos.id,
    market: pos.market,
    side: pos.side,
    size: r(pos.size, 6),
    entry_price: r(pos.entryPrice, 6),
    mark_price: r(pos.markPrice, 6),
    price_move_since_entry_pct: r(move, 3),
    leverage: r(pos.leverage, 2),
    collateral_usd: r(pos.collateralUsd, 2),
    unrealized_pnl_usd: r(pos.unrealizedPnlUsd, 2),
    pnl_pct_of_collateral: pos.unrealizedPnlUsd !== null && pos.collateralUsd ? r((pos.unrealizedPnlUsd / pos.collateralUsd) * 100, 2) : null,
    liquidation_price: r(pos.liqPrice, 6),
    liquidation_distance_pct: r(pos.liqDistancePct ?? null, 3),
    opened_at: pos.openedAt,
  };
}

/** How common a move of this size is for the asset, from its own history. */
export async function historyStats(deps: Pick<ToolDeps, 'feed' | 'market'>, market: string, movePct: number | null) {
  const point = await deps.feed.point(market).catch(() => null);
  const stats = await deps.market.getStats(market).catch(() => null);
  const y = stats?.windows['365d'];
  const returns = y?.dailyReturnsPct ?? [];
  const stdevPct = point?.dailyStdevPct ?? y?.daily.stdev_pct ?? null;
  let frequency: { sentence: string; once_every_days: number | null; not_seen_in_days: number | null } | null = null;
  if (movePct !== null && movePct !== 0 && returns.length) {
    const f = moveFrequency(returns, movePct, 1, movePct < 0 ? 'down' : 'up');
    frequency = { sentence: describeMoveFrequency(f, market, 'daily'), once_every_days: r(f.once_every_days, 1), not_seen_in_days: r(f.not_seen_in_days, 0) };
  }
  return {
    market,
    daily_move_stdev_pct: r(stdevPct, 3),
    typical_daily_move_pct: r(y?.daily.abs_percentiles?.p50 ?? null, 3),
    move_pct: movePct,
    move_in_stdevs: movePct !== null && stdevPct ? r(movePct / stdevPct, 2) : null,
    frequency,
    max_drawdown_365d_pct: r(y?.drawdown.max_drawdown_pct ?? null, 2),
    lookback_days: returns.length || null,
    source: 'CoinGecko market_chart history (sine derived stats)',
  };
}
