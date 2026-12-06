/**
 * The structured part of a chat reply: cards and actions.
 *
 * The model only names things (market tickers, position ids, an action type); the server builds
 * every card from real data (the feed, the trader's positions) and validates every action, so no
 * number in a card can be made up and no button can point at something that does not exist.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { findAsset } from '../market/assets.js';
import type { WatchDraft } from './watches.js';
import { checkAdvice } from './guard.js';
import { marketQuote, type ChatToolDeps } from './chat-tools.js';
import type { CalcResult } from './calc.js';
import type { WritePlanDraft } from './challenge.js';
import { fundingFactsCard, positionFactsCard, scenarioFactsCard, type FactsCard, type FactsHide, type FactsPosition } from './chat-facts.js';

export type { FactsCard, FactRow } from './chat-facts.js';

export type ChatCard =
  | { type: 'market'; symbol: string; name: string; price_usd: number | null; change_24h_pct: number | null; funding_rate_pct: number | null }
  | {
      type: 'position';
      position_id: string;
      market: string;
      side: 'long' | 'short';
      leverage: number;
      move_since_entry_pct: number | null;
      liquidation_distance_pct: number | null;
    }
  | FactsCard
  /** A calculator's table (POST /agent/calc's result), from a calculate call in this turn. */
  | ({ type: 'calc' } & CalcResult);

export type ChatAction =
  | { type: 'open_market'; label: string; symbol: string }
  | { type: 'draft_order'; label: string; symbol: string; side: 'long' | 'short'; leverage: number | null; margin_usd: number | null }
  /** draft: a plan drafted from the trader's own words (challenge my plan), to prefill the plan sheet. Saved only by the plan endpoint. */
  | { type: 'write_plan'; label: string; position_id: string; draft?: WritePlanDraft }
  /** The trader asked to be told about something: a drafted watch to confirm. Saved only by POST /watches. */
  | { type: 'confirm_watch'; label: string; watch: WatchDraft };

/** Cards in all; at most MAX_FACTS of them facts cards and MAX_CALC calculator tables. */
export const MAX_CARDS = 4;
export const MAX_FACTS = 2;
export const MAX_CALC = 2;

/**
 * Calculator cards from this turn's calculate calls: the latest result of each kind and title,
 * newest last, at most MAX_CALC. The tool's summary sentence is not part of the card.
 */
export function calcCards(calls: Array<{ tool: string; output: unknown }>): ChatCard[] {
  const out = new Map<string, ChatCard>();
  for (const c of calls) {
    if (c.tool !== 'calculate' || !c.output || typeof c.output !== 'object' || 'error' in c.output) continue;
    const { summary: _s, ...t } = c.output as CalcResult & { summary?: string };
    if (!Array.isArray(t.rows) || !Array.isArray(t.columns)) continue;
    const key = `${t.kind}:${t.title}`;
    out.delete(key);
    out.set(key, { type: 'calc', ...t });
  }
  return [...out.values()].slice(-MAX_CALC);
}
export const MAX_ACTIONS = 2;
export const MAX_LABEL = 28;
export const MAX_SUGGESTION = 40;

/** The tool the chat model answers through. Never run; its input is the reply. */
export const REPLY_TOOL: Anthropic.Tool = {
  name: 'reply',
  description:
    'Send your answer to the trader. Call this exactly once, as your last step, after any lookups. The server shows cards for the markets and positions you name (built from live data) and the action buttons you choose, after checking them.',
  input_schema: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'The answer: plain text, at most about 700 characters, up to 3 short paragraphs separated by a blank line. No markdown, lists or emoji.',
      },
      show_markets: { type: 'array', items: { type: 'string' }, description: 'Tickers (for example SOL) to show as market cards, only ones the answer is about. Up to 3 cards in total.' },
      show_positions: { type: 'array', items: { type: 'string' }, description: "position_id values of the trader's open positions the answer is about, shown as position cards with live numbers." },
      show_facts: {
        type: 'array',
        description:
          'Up to 2 figure cards the server builds from real data, so your text can stay short. position: the full figures of one open position (P&L, size, leverage, entry, price now, liquidation price and distance, plan). scenario: the result of your latest what_if call in this turn (give its position_id; omit it for a hypothetical position). funding: what funding costs or pays one open position per hour and per day at the current rate. A live position card is added for the same position.',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['position', 'scenario', 'funding'] },
            position_id: { type: 'string' },
          },
          required: ['kind'],
          additionalProperties: false,
        },
      },
      actions: {
        type: 'array',
        description: 'Up to 2 buttons. open_market: symbol. draft_order (only when the trader asked in this message to set up a trade): symbol, side, leverage, margin_usd. write_plan: position_id of an open position with no plan.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['open_market', 'draft_order', 'write_plan'] },
            label: { type: 'string', description: 'Button text, under 28 characters' },
            symbol: { type: 'string' },
            side: { type: 'string', enum: ['long', 'short'] },
            leverage: { type: 'number' },
            margin_usd: { type: 'number' },
            position_id: { type: 'string' },
          },
          required: ['type'],
          additionalProperties: false,
        },
      },
      suggestions: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to 3 short follow-up questions the trader might tap next, in their voice, under 40 characters each, specific to this conversation.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
};

/** One open position as the chat sees it (list_positions). */
export interface CardPosition {
  position_id: string;
  market: string;
  side: string;
  leverage: number | null;
  price_move_since_entry_pct: number | null;
  liquidation_distance_pct: number | null;
  plan: unknown | null;
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** What facts cards need besides the positions: hide settings, the time, the turn's what_if results and the funding rate. */
export interface FactsContext {
  hide: FactsHide;
  asOf: string;
  /** what_if outputs from this turn, oldest first. */
  whatIfs: Array<Record<string, unknown>>;
  /** Funding, percent per hour, for a market; null when unknown. */
  funding: (market: string) => Promise<number | null>;
}

/** Facts cards for what the model named (at most MAX_FACTS). Unknown positions and missing scenarios are dropped. */
export async function buildFacts(named: unknown, positions: CardPosition[], ctx: FactsContext): Promise<FactsCard[]> {
  const out: FactsCard[] = [];
  const seen = new Set<string>();
  for (const it of Array.isArray(named) ? named : []) {
    if (out.length >= MAX_FACTS) break;
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const id = typeof o.position_id === 'string' ? o.position_id.trim() : '';
    const pos = id ? (positions.find((x) => x.position_id === id) as (CardPosition & FactsPosition) | undefined) : undefined;
    const key = `${String(o.kind)}:${pos?.position_id ?? id}`;
    if (seen.has(key)) continue;
    let card: FactsCard | null = null;
    if (o.kind === 'position' && pos) card = positionFactsCard(pos, ctx.hide, ctx.asOf);
    else if (o.kind === 'funding' && pos) card = fundingFactsCard(pos, await ctx.funding(pos.market).catch(() => null), ctx.hide, ctx.asOf);
    else if (o.kind === 'scenario') {
      const w = [...ctx.whatIfs].reverse().find((x) => !('error' in x) && (id ? x.position_id === id : x.mode === 'new_position' || !x.position_id));
      card = w ? scenarioFactsCard(w, ctx.hide, ctx.asOf) : null;
    }
    if (!card) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

const positionCard = (p: CardPosition): ChatCard => ({
  type: 'position',
  position_id: p.position_id,
  market: p.market,
  side: p.side === 'short' ? 'short' : 'long',
  leverage: p.leverage ?? 1,
  move_since_entry_pct: p.price_move_since_entry_pct,
  liquidation_distance_pct: p.liquidation_distance_pct,
});

/**
 * Cards for what the model named: facts cards first (snapshots), then the named positions (live
 * cards; one is added for each facts card's position), then markets. Unknown names are dropped; at
 * most MAX_CARDS in all.
 */
export async function buildCards(
  deps: Pick<ChatToolDeps, 'feed' | 'market'>,
  named: { show_markets?: unknown; show_positions?: unknown; show_facts?: unknown },
  positions: CardPosition[],
  facts?: FactsContext,
): Promise<ChatCard[]> {
  const cards: ChatCard[] = facts ? await buildFacts(named.show_facts, positions, facts) : [];
  const seen = new Set<string>();
  const ids = [...strings(named.show_positions).map((x) => x.trim()), ...cards.flatMap((c) => (c.type === 'facts' && c.position_id ? [c.position_id] : []))];
  for (const id of ids) {
    const p = positions.find((x) => x.position_id === id);
    if (!p || seen.has(`p:${p.position_id}`) || cards.length >= MAX_CARDS) continue;
    seen.add(`p:${p.position_id}`);
    cards.push(positionCard(p));
  }
  for (const s of strings(named.show_markets)) {
    const a = findAsset(s.trim());
    if (!a || seen.has(`m:${a.symbol}`) || cards.length >= MAX_CARDS) continue;
    seen.add(`m:${a.symbol}`);
    const q = await marketQuote(deps, a.symbol);
    cards.push({
      type: 'market',
      symbol: a.symbol,
      name: a.name,
      price_usd: q?.price_usd ?? null,
      change_24h_pct: q?.change_24h_pct ?? null,
      funding_rate_pct: q?.funding_rate_pct_per_hour ?? null,
    });
  }
  return cards;
}

/** True when the trader's own message asks to set up, open or prepare a trade. */
export function asksToSetUpTrade(message: string): boolean {
  const setup =
    /\b(set (?:me |us |it )?up|setup|prepare|go|get me|draft|build|place|open|enter|start|create|put on|get me (?:into|in)|i want|i'd like|i would like|let me|give me)\b(?!\s+(?:positions?|orders?)\b)[^.?!]{0,40}?\b(long|short|trade|order|position)\b/i;
  // "Should I open a long?" asks for a call, not for a trade to be set up.
  // "2x long JUP with $50": a size and a side with no verb is still a request for a ticket.
  const bare = /\b\d{1,2}\s?x\b[^.?!]{0,30}\b(long|short)\b|\b(long|short)\b[^.?!]{0,30}\b\d{1,2}\s?x\b/i;
  return (setup.test(message) || bare.test(message)) && !/\b(should|shall|ought|worth)\b/i.test(message);
}

function cleanLabel(raw: unknown, fallback: string): string {
  let t = typeof raw === 'string' ? raw.replace(/[*_`#]+/g, '').replace(/\p{Extended_Pictographic}️?/gu, '').replace(/\s+/g, ' ').trim() : '';
  if (t && !checkAdvice(t).ok) t = '';
  if (t.length > MAX_LABEL) {
    const cut = t.slice(0, MAX_LABEL);
    const sp = t[MAX_LABEL] === ' ' ? MAX_LABEL : cut.lastIndexOf(' ');
    t = (sp >= 12 ? cut.slice(0, sp) : cut).trim();
  }
  return t || fallback.slice(0, MAX_LABEL);
}

const fmtLev = (x: number) => (Number.isInteger(x) ? `${x}x` : `${x.toFixed(1)}x`);

/**
 * Validated actions, at most MAX_ACTIONS. Unknown markets and positions are dropped; draft_order
 * is dropped unless the trader asked for a trade in this message, and its leverage is clamped to
 * the market's maximum; write_plan only for the trader's own open position without a plan.
 */
export function validateActions(
  raw: unknown,
  ctx: { message: string; positions: CardPosition[]; maxLeverage: (symbol: string) => number },
): ChatAction[] {
  const out: ChatAction[] = [];
  const seen = new Set<string>();
  const items = Array.isArray(raw) ? raw : [];
  for (const it of items) {
    if (out.length >= MAX_ACTIONS) break;
    if (!it || typeof it !== 'object') continue;
    const a = it as Record<string, unknown>;
    if (a.type === 'open_market') {
      const asset = findAsset(String(a.symbol ?? ''));
      if (!asset || seen.has(`open:${asset.symbol}`)) continue;
      seen.add(`open:${asset.symbol}`);
      out.push({ type: 'open_market', label: cleanLabel(a.label, `Open ${asset.symbol}`), symbol: asset.symbol });
    } else if (a.type === 'draft_order') {
      const asset = findAsset(String(a.symbol ?? ''));
      if (!asset || (a.side !== 'long' && a.side !== 'short') || !asksToSetUpTrade(ctx.message) || seen.has('draft')) continue;
      seen.add('draft');
      const max = ctx.maxLeverage(asset.symbol);
      const lev = num(a.leverage);
      const leverage = lev === null ? null : Math.round(Math.min(max, Math.max(1, lev)) * 10) / 10;
      const m = num(a.margin_usd);
      const margin = m === null || m <= 0 ? null : Math.round(Math.min(m, 1_000_000) * 100) / 100;
      const fallback = `Review ${leverage !== null ? `${fmtLev(leverage)} ` : ''}${asset.symbol} ${a.side}`;
      out.push({ type: 'draft_order', label: cleanLabel(a.label, fallback), symbol: asset.symbol, side: a.side, leverage, margin_usd: margin });
    } else if (a.type === 'write_plan') {
      const p = ctx.positions.find((x) => x.position_id === String(a.position_id ?? '').trim());
      if (!p || p.plan !== null || seen.has(`plan:${p.position_id}`)) continue;
      seen.add(`plan:${p.position_id}`);
      out.push({ type: 'write_plan', label: cleanLabel(a.label, `Write a plan for ${p.market}`), position_id: p.position_id });
    }
  }
  return out;
}

/** The model's follow-ups: plain, short, no advice; at most three. Empty when none are usable. */
export function cleanSuggestions(raw: unknown, question: string): string[] {
  const q = question.trim().toLowerCase().replace(/[?.!\s]+$/, '');
  const out: string[] = [];
  for (const s of strings(raw)) {
    const t = s.replace(/[*_`#]+/g, '').replace(/\p{Extended_Pictographic}️?/gu, '').replace(/\s+/g, ' ').trim();
    if (t.length < 3 || t.length >= MAX_SUGGESTION) continue;
    if (!checkAdvice(t).ok) continue;
    if (t.toLowerCase().replace(/[?.!\s]+$/, '') === q || out.includes(t)) continue;
    out.push(t);
    if (out.length === 3) break;
  }
  return out;
}

/** Stored jsonb back to a list (PGlite and node-postgres both parse jsonb; strings are tolerated). */
export function jsonList<T>(x: unknown): T[] {
  if (Array.isArray(x)) return x as T[];
  if (typeof x === 'string') {
    try {
      const v = JSON.parse(x);
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}
