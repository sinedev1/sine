/**
 * Recognises a calculator question in a chat message ("What if I close half?", "Compare leverage",
 * "2x vs 5x", "What will funding cost me over 3 days?", "Stress test") and turns it into a
 * calculator request, so the chat runs the calculation in code before the model writes a word and
 * the reply carries the table even when the model is off. Pure: no data is read here.
 */
import { findAsset } from '../market/assets.js';
import { mentionedMarkets } from '../market/mentions.js';
import type { Side } from '../perps/types.js';
import type { CalcRequest } from './calc-service.js';
import { DEFAULT_STRESS_MOVES, MAX_LEVERAGES, MAX_STRESS_MOVES } from './calc.js';

export interface IntentPosition {
  position_id: string;
  market: string;
  side: string;
  leverage: number | null;
  collateral_usd: number | null;
}

/** Common leverages to compare when the trader names fewer than two: three columns fit a phone. */
export const COMPARE_DEFAULTS = [2, 5, 10] as const;
const COMPARE_STEPS = [2, 3, 5, 10, 20] as const;
/** The position's own leverage with the two common steps nearest to it by ratio. */
export const aroundOwn = (own: number): number[] => [own, ...COMPARE_STEPS.filter((x) => Math.abs(x - own) > 0.05).sort((a, b) => Math.abs(Math.log(a / own)) - Math.abs(Math.log(b / own))).slice(0, 2)];
/** Margin for a comparison when neither the message nor a position gives one. */
export const COMPARE_DEFAULT_MARGIN = 100;

const WORD_PCT: Record<string, number> = { half: 50, 'a half': 50, third: 33, 'a third': 33, quarter: 25, 'a quarter': 25, 'three quarters': 75, 'two thirds': 67 };
const UNIT_HOURS: Record<string, number> = { h: 1, hr: 1, hrs: 1, hour: 1, hours: 1, d: 24, day: 24, days: 24, w: 168, wk: 168, week: 168, weeks: 168, month: 720, months: 720 };

function pickPosition(ctx: { focus: IntentPosition | null; positions: IntentPosition[]; message: string }): IntentPosition | null {
  if (ctx.focus) return ctx.focus;
  const named = mentionedMarkets(ctx.message);
  const byMarket = ctx.positions.filter((p) => named.includes(p.market));
  if (byMarket.length === 1) return byMarket[0]!;
  return ctx.positions.length === 1 ? ctx.positions[0]! : null;
}

/** Hours in "over 3 days", "for 12 hours", "a week", "overnight"; null when no period is named. */
export function periodHours(message: string): number | null {
  const t = message.toLowerCase();
  const m = t.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|days?|d|weeks?|wks?|w|months?)\b/);
  if (m) return Number(m[1]) * (UNIT_HOURS[m[2]!] ?? UNIT_HOURS[m[2]!.replace(/s$/, '')] ?? 1);
  if (/\b(a|one|per|each|this) week\b|\bweekly\b/.test(t)) return 168;
  if (/\b(a|one|per|each) month\b|\bmonthly\b/.test(t)) return 720;
  if (/\bovernight\b/.test(t)) return 12;
  if (/\b(a|one|per|each) day\b|\btoday\b|\bdaily\b|\b24 ?h\b/.test(t)) return 24;
  return null;
}

/** A calculator request for this message, or null when it is not a calculator question. */
export function calcFromText(message: string, ctx: { focus: IntentPosition | null; positions: IntentPosition[]; market: string | null }): CalcRequest | null {
  const t = message.toLowerCase().replace(/[’']/g, "'");

  // Partial close: "what if I close half", "close 25%", "take a third off", "reduce by 40%".
  const close = t.match(/\b(?:close|closed|closing|take|took|sell|reduce|trim|cut)\b(?:\s+(?:out|off|by|of|my|it|the|position))*\s+(half|a half|a third|third|a quarter|quarter|three quarters|two thirds|(\d{1,3}(?:\.\d+)?)\s*%)/);
  if (close) {
    const pct = close[2] ? Number(close[2]) : WORD_PCT[close[1]!]!;
    const p = pickPosition({ ...ctx, message });
    if (p && pct > 0 && pct <= 100) return { kind: 'partial_close', position_id: p.position_id, close_pct: pct };
  }

  // Compare leverage: "compare leverage", "2x vs 5x", "5x or 10x".
  const levs = [...t.matchAll(/(\d{1,3}(?:\.\d)?)\s?[x×](?![a-z])/g)].map((m) => Number(m[1])).filter((x) => x >= 1 && x <= 1000);
  const comparing = /\bcompar(e|ing|ison)\b[^.?!]{0,30}\bleverage|\bleverage\b[^.?!]{0,20}\bcompar|\bwhich leverage\b|\bdifferent leverage/.test(t) || (levs.length >= 2 && /\b(vs\.?|versus|or|compared|against|and)\b/.test(t));
  if (comparing) {
    const p = pickPosition({ ...ctx, message });
    const named = mentionedMarkets(message);
    const market = named[0] ?? ctx.market ?? p?.market ?? null;
    if (market && findAsset(market)) {
      const side: Side = /\bshort\b/.test(t) ? 'short' : /\blong\b/.test(t) ? 'long' : p?.market === market && p.side === 'short' ? 'short' : 'long';
      const dollars = t.match(/\$\s?(\d[\d,]*(?:\.\d+)?)/);
      const margin = dollars ? Number(dollars[1]!.replace(/,/g, '')) : p?.market === market && p.collateral_usd ? Math.round(p.collateral_usd * 100) / 100 : COMPARE_DEFAULT_MARGIN;
      let leverages = [...new Set(levs)];
      if (leverages.length < 2) {
        const own = p?.market === market && p.leverage ? Math.round(p.leverage * 10) / 10 : null;
        leverages = [...new Set([...leverages, ...(own ? aroundOwn(own) : COMPARE_DEFAULTS)])].slice(0, 3);
      }
      if (margin > 0) return { kind: 'compare_leverage', market, side, margin_usd: margin, leverages: leverages.slice(0, MAX_LEVERAGES).sort((a, b) => a - b) };
    }
  }

  // Funding cost over a period: needs a period or the words "funding cost".
  if (/\bfunding\b/.test(t)) {
    const hours = periodHours(t);
    if (hours !== null || /\bfunding (cost|costs)\b|\bcost (of|in) funding\b/.test(t)) {
      const p = pickPosition({ ...ctx, message });
      if (p) return { kind: 'funding_cost', position_id: p.position_id, hours: hours ?? 24 };
    }
  }

  // Stress test: "stress test", "what if everything drops 15%", "what if the market crashes".
  const stress = /\bstress[- ]?test\b|\bwhat if (?:everything|the (?:whole )?market|prices?|crypto|it all|all (?:of )?(?:it|them|my positions)|the market)\s+(?:drops?|falls?|dumps?|crash(?:es)?|tanks?|rises?|pumps?|rallies|moves?)\b/.test(t);
  if (stress) {
    const nums = [...t.matchAll(/(\d{1,2}(?:\.\d)?)\s*%/g)].map((m) => Number(m[1]));
    const down = /\b(drops?|falls?|dumps?|crash(es)?|tanks?|down)\b/.test(t);
    const up = /\b(rises?|pumps?|rallies|up)\b/.test(t);
    let moves: number[] = [...DEFAULT_STRESS_MOVES];
    if (nums.length) moves = [...new Set(nums.flatMap((n) => (down && !up ? [-n] : up && !down ? [n] : [-n, n])))].slice(0, MAX_STRESS_MOVES);
    const account = /\b(everything|all|account|positions|portfolio|whole)\b/.test(t);
    const p = account ? null : ctx.focus ?? (ctx.positions.length === 1 ? ctx.positions[0]! : null);
    return p ? { kind: 'stress', position_id: p.position_id, moves_pct: moves } : { kind: 'stress', moves_pct: moves };
  }
  return null;
}
