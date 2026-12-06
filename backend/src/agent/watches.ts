/**
 * Watches: plain-language monitoring. The trader types what they want to hear about; sine turns
 * it into a structured rule over metrics it truly has (funding, price, open interest change,
 * distance to liquidation, the funding cost of holding a position, the lines of a plan), shows
 * what it understood, and saves it only after the trader confirms.
 *
 * Pure functions only: the rule-based parser (the fallback when the model is off, and the source
 * of truth for anything the model proposes: every rule passes validateRule), the summary of what
 * sine understood, evaluation against readings, and the message a firing writes. No advice, no
 * prediction: a watch states a measured fact when it becomes true.
 */
import { findAsset } from '../market/assets.js';
import { mentionedMarkets } from '../market/mentions.js';
import type { Side } from '../perps/types.js';
import { factMoney, factPct, factPrice } from './chat-facts.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const MINUS = '−';

export const WATCH_METRICS = ['funding', 'liq_distance', 'price', 'open_interest_change', 'holding_cost', 'plan_condition'] as const;
export type WatchMetric = (typeof WATCH_METRICS)[number];
export type WatchOp = 'above' | 'below';

export interface WatchRule {
  metric: WatchMetric;
  market: string | null;
  position_id: string | null;
  op: WatchOp;
  value: number;
  window: string | null;
  unit: string;
}

export interface Watch {
  id: string;
  text: string;
  summary: string;
  rule: WatchRule;
  paused: boolean;
  created_at: string;
  last_fired_at: string | null;
}

export interface WatchDraft {
  text: string;
  summary: string;
  rule: WatchRule;
}

/** Units per metric (the first is the default). */
export const WATCH_UNITS: Record<WatchMetric, string[]> = {
  funding: ['percentile', '%/h'],
  liq_distance: ['%'],
  price: ['usd'],
  open_interest_change: ['%'],
  holding_cost: ['usd/day'],
  plan_condition: ['lines'],
};

/** An open position the rule may point at. */
export interface WatchPosition {
  id: string;
  market: string;
  side: Side;
}

export interface RuleContext {
  positions: WatchPosition[];
}

/** Most watches a trader can keep. */
export const MAX_WATCHES = 20;
export const WATCH_TEXT_MAX = 200;
/** A watch that fired does not fire again within this long, even if it re-arms. */
export const WATCH_MIN_GAP_HOURS = 1;

// ---------------------------------------------------------------- validation

/**
 * The only way a rule gets in: checks and normalizes every field. Markets must be listed, a
 * position must be one of the trader's open ones, values must be in range. Returns the reason it
 * cannot be watched otherwise.
 */
export function validateRule(raw: unknown, ctx: RuleContext): { ok: true; rule: WatchRule } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'no rule' };
  const o = raw as Record<string, unknown>;
  const metric = o.metric as WatchMetric;
  if (!(WATCH_METRICS as readonly string[]).includes(String(metric))) return { ok: false, reason: 'unknown metric' };
  let op: WatchOp = o.op === 'below' ? 'below' : o.op === 'above' ? 'above' : (null as unknown as WatchOp);
  if (!op) return { ok: false, reason: 'op must be above or below' };
  const rawValue = typeof o.value === 'string' ? Number(o.value) : o.value;
  if (!fin(rawValue)) return { ok: false, reason: 'value must be a number' };
  let value: number = rawValue;
  const units = WATCH_UNITS[metric];
  const unit = typeof o.unit === 'string' && units.includes(o.unit) ? o.unit : units[0]!;
  const marketRaw = typeof o.market === 'string' && o.market.trim() ? o.market.trim() : null;
  const asset = marketRaw ? findAsset(marketRaw) : null;
  if (marketRaw && !asset) return { ok: false, reason: `unknown market ${marketRaw}` };
  let market = asset?.symbol ?? null;
  let positionId = typeof o.position_id === 'string' && o.position_id.trim() ? o.position_id.trim() : null;
  let window: string | null = null;

  const positional = metric === 'liq_distance' || metric === 'holding_cost' || metric === 'plan_condition';
  if (positional) {
    if (positionId) {
      const p = ctx.positions.find((x) => x.id === positionId);
      if (!p) return { ok: false, reason: 'that position is not open' };
      market = p.market;
    }
  } else {
    positionId = null;
    if (!market) return { ok: false, reason: 'a market is needed' };
  }

  switch (metric) {
    case 'funding':
      if (unit === 'percentile') {
        if (value <= 0 || value >= 100) return { ok: false, reason: 'percentile must be between 0 and 100' };
        window = '30d';
      } else if (Math.abs(value) > 1) return { ok: false, reason: 'funding per hour out of range' };
      break;
    case 'price':
      if (value <= 0) return { ok: false, reason: 'price must be above zero' };
      break;
    case 'open_interest_change':
      if (value === 0 || Math.abs(value) > 500) return { ok: false, reason: 'open interest change out of range' };
      // "Falls 10%": below −10, whatever sign was given.
      value = op === 'below' ? -Math.abs(value) : Math.abs(value);
      window = o.window === '1h' ? '1h' : '24h';
      break;
    case 'liq_distance':
      if (value <= 0 || value > 100) return { ok: false, reason: 'distance must be between 0 and 100 percent' };
      op = 'below';
      break;
    case 'holding_cost':
      if (value <= 0) return { ok: false, reason: 'cost must be above zero' };
      op = 'above';
      break;
    case 'plan_condition':
      op = 'above';
      value = 0;
      break;
  }
  return { ok: true, rule: { metric, market, position_id: positionId, op, value: Number(value.toPrecision(8)), window, unit } };
}

// ---------------------------------------------------------------- what sine understood

const posName = (p: WatchPosition) => `${p.market} ${p.side}`;
const plain = (x: number) => (Number.isInteger(x) ? String(x) : String(Number(x.toFixed(4))));
export const fmtPerHour = (x: number) => `${x < 0 ? MINUS : ''}${Math.abs(x).toFixed(4)}% an hour`;

function subject(rule: WatchRule, ctx: RuleContext, any: string, mine: (name: string) => string): string {
  const p = rule.position_id ? ctx.positions.find((x) => x.id === rule.position_id) : null;
  if (p) return mine(`your ${posName(p)}`);
  if (rule.market) return mine(`your ${rule.market} position`);
  return any;
}

/** One line: what sine will watch. Built from the rule only, never from the model's words. */
export function summarize(rule: WatchRule, ctx: RuleContext): string {
  const m = rule.market ?? '';
  switch (rule.metric) {
    case 'funding':
      if (rule.unit === 'percentile') {
        return rule.op === 'above'
          ? `${m} funding above the top ${plain(100 - rule.value)}% of its last 30 days`
          : `${m} funding in the bottom ${plain(rule.value)}% of its last 30 days`;
      }
      return `${m} funding ${rule.op} ${fmtPerHour(rule.value)}`;
    case 'price':
      return `${m} price ${rule.op} ${factPrice(rule.value)}`;
    case 'open_interest_change':
      return `${m} open interest ${rule.value >= 0 ? 'up' : 'down'} ${plain(Math.abs(rule.value))}% or more in ${rule.window === '1h' ? 'an hour' : '24 hours'}`;
    case 'liq_distance':
      return `${subject(rule, ctx, 'Any position', (s) => s.charAt(0).toUpperCase() + s.slice(1))} within ${plain(rule.value)}% of liquidation`;
    case 'holding_cost':
      return `Funding on ${subject(rule, ctx, 'any position', (s) => s)} above ${factMoney(rule.value)} a day`;
    case 'plan_condition':
      return rule.position_id || rule.market ? `A line in the plan for ${subject(rule, ctx, '', (s) => s)} reached` : 'Any line in your plans reached';
  }
}

// ---------------------------------------------------------------- rule-based parser

const num = (s: string) => Number(s.replace(/,/g, ''));

/**
 * Text to a rule without a model. Recognises the common ways of asking; anything else is null
 * (the model may still understand it; its rule is validated the same way).
 */
export function parseWatchText(text: string, ctx: RuleContext & { prices?: Map<string, number> }): WatchRule | null {
  const t = text.toLowerCase();
  const markets = mentionedMarkets(text);
  const market = markets[0] ?? null;
  const ownIn = (m: string | null) => (m ? ctx.positions.filter((p) => p.market === m) : []);
  const positionFor = (m: string | null) => (ownIn(m).length === 1 ? ownIn(m)[0]!.id : null);
  const pct = t.match(/(-?\d+(?:\.\d+)?)\s*(?:%|percent|per ?cent)/);
  const dollars = text.match(/\$\s?(\d[\d,]*(?:\.\d+)?)/) ?? t.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?)\b/);
  const down = /\b(drops?|dropping|falls?|falling|fell|down|below|under|dips?|lower|less than|sinks?|negative|flips?)\b/.test(t);
  const done = (raw: Record<string, unknown>) => {
    const v = validateRule(raw, ctx);
    return v.ok ? v.rule : null;
  };

  if (/liquidat/.test(t)) {
    return done({ metric: 'liq_distance', market, position_id: positionFor(market), op: 'below', value: pct ? Math.abs(num(pct[1]!)) : 10, unit: '%' });
  }
  if (/\b(plan|my line|my lines|a line|invalidat|stop line)\b/.test(t)) {
    return done({ metric: 'plan_condition', market, position_id: positionFor(market), op: 'above', value: 0, unit: 'lines' });
  }
  if (dollars && /\b(holding cost|costs?|costing|paying|pays?)\b/.test(t) && /(a day|per day|daily|\/ ?day|holding cost)/.test(t)) {
    return done({ metric: 'holding_cost', market, position_id: positionFor(market), op: 'above', value: num(dollars[1]!), unit: 'usd/day' });
  }
  if (/\bfunding\b/.test(t)) {
    if (!market) return null;
    if (/\b(negative|below zero|flips?|turns? negative)\b/.test(t) && !pct) return done({ metric: 'funding', market, op: 'below', value: 0, unit: '%/h' });
    const top = t.match(/\btop\s+(\d+(?:\.\d+)?)\s*%/);
    if (top) return done({ metric: 'funding', market, op: 'above', value: 100 - num(top[1]!), unit: 'percentile', window: '30d' });
    const bottom = t.match(/\bbottom\s+(\d+(?:\.\d+)?)\s*%/);
    if (bottom) return done({ metric: 'funding', market, op: 'below', value: num(bottom[1]!), unit: 'percentile', window: '30d' });
    if (pct) {
      const per8 = /\b(8 ?h|8 ?hours?|eight hours?)\b/.test(t);
      const v = num(pct[1]!) / (per8 ? 8 : 1);
      return done({ metric: 'funding', market, op: down ? 'below' : 'above', value: v, unit: '%/h' });
    }
    if (/\b(low|lowest|very negative|unusually low)\b/.test(t) && !/\b(high|extreme|spike)/.test(t)) return done({ metric: 'funding', market, op: 'below', value: 10, unit: 'percentile', window: '30d' });
    return done({ metric: 'funding', market, op: 'above', value: 90, unit: 'percentile', window: '30d' });
  }
  if (/\b(open interest|oi)\b/.test(t)) {
    if (!market) return null;
    const window = /\b(an hour|1 ?h|one hour|hourly|in an hour)\b/.test(t) ? '1h' : '24h';
    const v = pct ? Math.abs(num(pct[1]!)) : 10;
    return done({ metric: 'open_interest_change', market, op: down ? 'below' : 'above', value: down ? -v : v, window, unit: '%' });
  }
  if (market && (dollars || /\b(price|hits?|reaches?|trades? (at|above|below)|breaks?|goes (above|below|over|under)|gets to|crosses)\b/.test(t))) {
    const m = dollars ?? text.match(/\b(?:at|to|above|below|over|under|hits?|reaches?|past)\s+(\d[\d,]*(?:\.\d+)?)\b/i);
    if (!m) return null;
    const level = num(m[1]!);
    const now = ctx.prices?.get(market) ?? null;
    const up = /\b(above|over|rises?|up|higher|breaks? out|exceeds?|more than)\b/.test(t);
    const op: WatchOp = down && !up ? 'below' : up && !down ? 'above' : fin(now) ? (level < now ? 'below' : 'above') : 'above';
    return done({ metric: 'price', market, op, value: level, unit: 'usd' });
  }
  return null;
}

/** True when the trader's message asks to be told about something (chat proposes a watch). */
export function asksToWatch(message: string): boolean {
  return /\b(tell|let|notify|alert|ping|warn|message) me (know )?(when|whenever|if|once|as soon as)\b|\b(watch|keep an eye on|monitor|track)\b[^.?!]{0,60}\b(for|when|if)\b|\bset (up )?(an? )?(alert|watch)\b/i.test(message);
}

// ---------------------------------------------------------------- evaluation

/** What the engine reads for one watch. Positions are the trader's open ones, with figures. */
export interface WatchReadings {
  point: { price: number; fundingRatePctPerHour: number | null; fundingPercentile: number | null; oiChange1hPct: number | null; oiChange24hPct: number | null } | null;
  positions: Array<WatchPosition & { liq_distance_pct: number | null; funding_cost_per_day_usd: number | null; plan_met: string[] }>;
}

export interface WatchHit {
  /** True when the rule holds now. */
  holds: boolean;
  /** The figure compared, for the evidence. null when there was nothing to read. */
  reading: number | null;
  /** The message a firing writes (only meaningful when holds). */
  message: string;
  /** The position it is about, when one. */
  position_id: string | null;
}

const cmp = (op: WatchOp, x: number, v: number) => (op === 'above' ? x >= v : x <= v);

function positionsFor(rule: WatchRule, r: WatchReadings) {
  return r.positions.filter((p) => (rule.position_id ? p.id === rule.position_id : rule.market ? p.market === rule.market : true));
}

/** Evaluate one rule. null when there is nothing to read (no reading, no such position). */
export function evaluateWatch(rule: WatchRule, r: WatchReadings): WatchHit | null {
  const m = rule.market ?? '';
  switch (rule.metric) {
    case 'funding': {
      const p = r.point;
      if (!p || !fin(p.fundingRatePctPerHour)) return null;
      if (rule.unit === 'percentile') {
        if (!fin(p.fundingPercentile)) return null;
        const holds = cmp(rule.op, p.fundingPercentile, rule.value);
        const pc = Math.round(p.fundingPercentile);
        const rel = rule.op === 'above' ? `higher than ${pc}% of its last 30 days` : `lower than ${100 - pc}% of its last 30 days`;
        return { holds, reading: p.fundingPercentile, position_id: null, message: `${m} funding is ${fmtPerHour(p.fundingRatePctPerHour)}, ${rel}.` };
      }
      const holds = cmp(rule.op, p.fundingRatePctPerHour, rule.value);
      return { holds, reading: p.fundingRatePctPerHour, position_id: null, message: `${m} funding is ${fmtPerHour(p.fundingRatePctPerHour)}, ${rule.op} the ${fmtPerHour(rule.value)} you set.` };
    }
    case 'price': {
      if (!r.point || !fin(r.point.price)) return null;
      return { holds: cmp(rule.op, r.point.price, rule.value), reading: r.point.price, position_id: null, message: `${m} is at ${factPrice(r.point.price)}, ${rule.op} the ${factPrice(rule.value)} you set.` };
    }
    case 'open_interest_change': {
      const ch = rule.window === '1h' ? r.point?.oiChange1hPct : r.point?.oiChange24hPct;
      if (!fin(ch)) return null;
      return {
        holds: cmp(rule.op, ch, rule.value),
        reading: ch,
        position_id: null,
        message: `${m} open interest is ${ch >= 0 ? 'up' : 'down'} ${factPct(Math.abs(ch))} over ${rule.window === '1h' ? 'the last hour' : '24 hours'}.`,
      };
    }
    case 'liq_distance': {
      const ps = positionsFor(rule, r).filter((p) => fin(p.liq_distance_pct));
      if (!ps.length) return null;
      const p = [...ps].sort((a, b) => a.liq_distance_pct! - b.liq_distance_pct!)[0]!;
      return {
        holds: p.liq_distance_pct! <= rule.value,
        reading: p.liq_distance_pct,
        position_id: p.id,
        message: `Your ${posName(p)} is ${factPct(p.liq_distance_pct!)} from liquidation, inside the ${plain(rule.value)}% you set.`,
      };
    }
    case 'holding_cost': {
      const ps = positionsFor(rule, r).filter((p) => fin(p.funding_cost_per_day_usd));
      if (!ps.length) return null;
      const p = [...ps].sort((a, b) => b.funding_cost_per_day_usd! - a.funding_cost_per_day_usd!)[0]!;
      return {
        holds: p.funding_cost_per_day_usd! >= rule.value,
        reading: p.funding_cost_per_day_usd,
        position_id: p.id,
        message: `Your ${posName(p)} pays about ${factMoney(p.funding_cost_per_day_usd!)} a day in funding at the current rate, above the ${factMoney(rule.value)} you set.`,
      };
    }
    case 'plan_condition': {
      const ps = positionsFor(rule, r);
      if (!ps.length) return null;
      const p = ps.find((x) => x.plan_met.length) ?? ps[0]!;
      const first = p.plan_met[0];
      return {
        holds: Boolean(first),
        reading: p.plan_met.length,
        position_id: p.id,
        message: first ? `A line in the plan for your ${posName(p)} was reached: ${first.charAt(0).toLowerCase()}${first.slice(1)}.` : '',
      };
    }
  }
}

/** The agent message a firing writes: the fact, then the trader's own words. */
export function watchMessage(hit: WatchHit, text: string): string {
  const q = text.trim().replace(/\s+/g, ' ');
  const short = q.length > 80 ? `${q.slice(0, 79).trimEnd()}…` : q;
  return `${hit.message} You asked: "${short}"`;
}
