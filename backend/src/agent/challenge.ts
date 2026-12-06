/**
 * "Challenge my plan": what a plan does not say, each from a check in code, phrased as a question
 * for the trader. Never advice, never a judgement of the trade: the checks only compare the plan
 * with figures sine has (the liquidation price, the trader's own rules, funding at the current rate
 * over the plan's own horizon) and note what is missing (a line where it is wrong, a time limit).
 *
 * Pure functions only. The draft (`draftFromText`) turns the trader's own words into plan fields
 * with the rule-based drafter's patterns; nothing is saved here or anywhere until the trader
 * confirms the plan in the app.
 */
import type { Side } from '../perps/types.js';
import { factPct, factPrice } from './chat-facts.js';
import { fmtPeriod, fundingOver, money } from './calc.js';
import { fmtLev } from './insights.js';
import type { TradingRules } from './settings.js';
import type { InvalidationInput, ThesisDraft } from './thesis.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const sideWord = (s: Side) => (s === 'short' ? 'short' : 'long');

export interface ChallengeCondition {
  type: string;
  params: Record<string, unknown>;
}

export interface ChallengeInput {
  market: string;
  side: Side;
  leverage: number | null;
  margin_usd: number | null;
  notional_usd: number | null;
  entry: number | null;
  mark: number | null;
  liq_price: number | null;
  /** null: no plan recorded (and none in the trader's words). */
  plan: {
    wrong_if: ChallengeCondition[];
    /** How long the plan holds the trade, hours (horizon or a time condition); null when it does not say. */
    hold_hours: number | null;
    /** Hours left until the horizon; null when unknown. */
    hours_left: number | null;
    target: number | null;
  } | null;
  rules: TradingRules;
  funding_rate_pct_per_hour: number | null;
  /** No dollar figures (hide_pnl = all). */
  hideMoney: boolean;
}

export type ChallengeId =
  | 'no_plan'
  | 'no_line'
  | 'no_time'
  | 'line_beyond_liquidation'
  | 'line_reached'
  | 'target_wrong_side'
  | 'above_leverage_rule'
  | 'above_margin_rule'
  | 'funding_over_horizon';

export interface ChallengeQuestion {
  id: ChallengeId;
  text: string;
}

/** Funding over the horizon is mentioned from this share of the margin. */
export const FUNDING_SHARE_PCT = 0.5;
export const MAX_QUESTIONS = 5;
export const NOTHING_STANDS_OUT =
  'I checked your plan for a line where it is wrong, a time limit, the liquidation price, your own rules and funding over its horizon. Nothing stood out.';

/** What the plan does not say, as questions; [] when every check passes. */
export function challengePlan(a: ChallengeInput): ChallengeQuestion[] {
  const out: ChallengeQuestion[] = [];
  const name = `${a.market} ${sideWord(a.side)}`;
  const plan = a.plan;
  if (!plan) {
    out.push({ id: 'no_plan', text: `There is no plan for this ${name}. What would tell you the idea is wrong, and how long will you give it?` });
  } else {
    const lines = plan.wrong_if.filter((c) => c.type === 'price_level' && fin(Number(c.params.price)));
    if (!plan.wrong_if.length) out.push({ id: 'no_line', text: 'Your plan does not say what would prove it wrong. What would?' });
    else if (!lines.length) out.push({ id: 'no_line', text: 'Your plan has no price at which it is wrong. Is there a level where you would say the idea failed?' });
    const timed = plan.hold_hours !== null || plan.wrong_if.some((c) => c.type === 'time_elapsed');
    if (!timed) out.push({ id: 'no_time', text: 'Your plan has no time limit. How long will you give it to work?' });
    for (const c of lines) {
      const level = Number(c.params.price);
      const against = a.side === 'long' ? c.params.direction !== 'above' : c.params.direction === 'above';
      if (!against) continue;
      if (fin(a.liq_price) && a.liq_price > 0 && (a.side === 'long' ? level <= a.liq_price : level >= a.liq_price)) {
        out.push({
          id: 'line_beyond_liquidation',
          text: `Your line at ${factPrice(level)} is past the liquidation price of ${factPrice(a.liq_price)}, so the position would be liquidated before price got there. Is that the line you meant?`,
        });
        break;
      }
      if (fin(a.mark) && (a.side === 'long' ? a.mark <= level : a.mark >= level)) {
        out.push({ id: 'line_reached', text: `Price (${factPrice(a.mark)}) is already past your line at ${factPrice(level)}. Does the plan still hold?` });
        break;
      }
    }
    if (fin(plan.target) && fin(a.entry) && (a.side === 'long' ? plan.target < a.entry : plan.target > a.entry)) {
      out.push({
        id: 'target_wrong_side',
        text: `Your target of ${factPrice(plan.target)} is ${a.side === 'long' ? 'below' : 'above'} your entry of ${factPrice(a.entry)} for a ${sideWord(a.side)}. Is that the target you meant?`,
      });
    }
  }
  if (fin(a.rules.max_leverage) && fin(a.leverage) && a.leverage > a.rules.max_leverage + 1e-9) {
    out.push({
      id: 'above_leverage_rule',
      text: `This position is at ${fmtLev(a.leverage)}, above the maximum of ${fmtLev(a.rules.max_leverage)} you set for yourself. Was that a choice you made on purpose?`,
    });
  }
  if (fin(a.rules.max_margin_usd) && fin(a.margin_usd) && a.margin_usd > a.rules.max_margin_usd + 0.005) {
    out.push({
      id: 'above_margin_rule',
      text: a.hideMoney
        ? 'This position uses more margin than the maximum per trade you set for yourself. Did you mean to go over it?'
        : `This position uses ${money(a.margin_usd)} of margin, above the ${money(a.rules.max_margin_usd)} per trade you set for yourself. Did you mean to go over it?`,
    });
  }
  const hours = plan ? (plan.hours_left ?? plan.hold_hours) : null;
  if (fin(hours) && hours > 0 && fin(a.funding_rate_pct_per_hour) && fin(a.notional_usd) && a.notional_usd > 0) {
    const cost = fundingOver(a.side, a.notional_usd, a.funding_rate_pct_per_hour, hours);
    const share = fin(a.margin_usd) && a.margin_usd > 0 ? (cost / a.margin_usd) * 100 : null;
    if (cost > 0 && (share === null || share >= FUNDING_SHARE_PCT)) {
      const left = plan!.hours_left !== null ? `the ${fmtPeriod(Math.round(hours))} left in your plan` : `the ${fmtPeriod(Math.round(hours))} your plan holds it`;
      const amount = a.hideMoney ? (share !== null ? `${factPct(share)} of the margin` : 'a cost') : `about ${money(cost)}${share !== null ? ` (${factPct(share)} of the margin)` : ''}`;
      out.push({
        id: 'funding_over_horizon',
        text: `At the current rate, funding over ${left} comes to ${amount}. The rate changes every hour; does the plan allow for that cost?`,
      });
    }
  }
  return out.slice(0, MAX_QUESTIONS);
}

/** The reply text: the questions after one lead line, or the all-clear. */
export function challengeText(qs: ChallengeQuestion[], maxChars = 700): string {
  if (!qs.length) return NOTHING_STANDS_OUT;
  // Without a plan there is nothing to say "your plan does not say" about: the questions alone.
  let out = qs[0]!.id === 'no_plan' ? '' : qs.length === 1 ? 'One thing your plan does not say yet.' : 'A few things your plan does not say yet.';
  for (const q of qs) {
    if (out.length + 1 + q.text.length > maxChars) break;
    out = out ? `${out} ${q.text}` : q.text;
  }
  return out;
}

// ---------------------------------------------------------------- the trader's words to a draft

/** True when the trader asks to have their plan challenged. */
export function asksToChallenge(message: string): boolean {
  return /\b(challenge|poke holes in|stress[- ]?test|pressure[- ]?test|critique|question) (my|the|this) (plan|thesis|idea|trade)\b|\bwhat am i missing\b|\bwhat('s| is) (wrong|missing) (with|in|from) (my|the|this) (plan|thesis|idea)\b|\bholes in my (plan|thesis|idea)\b/i.test(
    message,
  );
}

/** The trader's own plan words in a challenge message: what follows "challenge my plan:" and the like. */
export function planWords(message: string): string {
  return message
    .replace(/\b(can you |could you |please )?(challenge|poke holes in|stress[- ]?test|pressure[- ]?test|critique|question) (my|the|this) (plan|thesis|idea|trade)\b[:.,!?-]*/gi, ' ')
    .replace(/\bwhat am i missing\b[?.!]*/gi, ' ')
    .replace(/\bwhat('s| is) (wrong|missing) (with|in|from) (my|the|this) (plan|thesis|idea)\b[?.!]*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface WritePlanDraft {
  text: string;
  wrong_if: InvalidationInput[];
  hold_hours: number | null;
}

/**
 * A draft for the plan sheet from the trader's own words: only what they said (no suggested
 * levels). null when the words give nothing concrete (no condition and no time).
 */
export function draftFromWords(d: ThesisDraft): WritePlanDraft | null {
  const wrong_if = d.invalidations.filter((i) => i.origin === 'from_text').map((i) => ({ type: i.type, params: i.params }) as InvalidationInput);
  const hold_hours = d.horizon?.days !== undefined ? Number((d.horizon.days * 24).toFixed(2)) : null;
  if (!wrong_if.length && hold_hours === null) return null;
  return { text: d.reasoning, wrong_if, hold_hours };
}
