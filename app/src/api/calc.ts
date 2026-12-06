/**
 * The calculators (POST /agent/calc): what closing part of a position leaves,
 * the same margin at other leverages, funding over a stretch of time, and a
 * stress test of price moves. Worked out and formatted by the backend's code
 * (no model call); the app only draws the table (components/chat/CalcCard).
 *
 * The Agent tab offers them as suggestion chips for an open position
 * (`calcChips`). A chip's request goes straight to the endpoint; a missing
 * route or a failure sends the chip's question to the chat instead.
 *
 * Not in schema.d.ts yet: the call goes through `authed` (api/overview.ts).
 * `calcChips` and `leverageSet` are pure: covered by test/calc.test.mjs.
 */
import { parseCalc, type CalcResult, type Side } from "./chatContent";
import { ApiRequestError } from "./client";
import { authed } from "./overview";

export type CalcRequest =
  | { kind: "compare_leverage"; market: string; side: Side; margin_usd: number; leverages: number[] }
  | { kind: "partial_close"; position_id: string; close_pct: number }
  | { kind: "funding_cost"; position_id?: string; market?: string; side?: Side; notional_usd?: number; hours: number }
  | { kind: "stress"; position_id?: string; moves_pct?: number[] };

/** POST /agent/calc, checked. Rejects when the route is missing or the answer is not a table. */
export const runCalc = (r: CalcRequest, signal?: AbortSignal): Promise<CalcResult> =>
  authed<unknown>("POST", "/agent/calc", r, signal).then((raw) => {
    const c = parseCalc(raw);
    if (!c) throw new ApiRequestError({ kind: "parse", message: "Unexpected response from /agent/calc" });
    return c;
  });

/* ------------------------------------------------------------------ chips */

/** What a chip needs from an open position. */
export type CalcPosition = { id: string; market: string; side: Side; leverage: number; collateral_usd: number | null };

export type CalcChipKey = "half" | "leverage" | "stress";
/** A suggestion chip that asks a calculator: its question (shown as the trader's message) and the request. */
export type CalcChip = { key: CalcChipKey; question: string; request: CalcRequest; position_id: string; market: string };

const STEPS = [2, 3, 5, 10, 20];

/**
 * Three leverages to compare for a position: its own, and the two common
 * steps nearest to it (by ratio), lowest first. Three columns fit a phone;
 * four do not. Never more than `max`.
 */
export function leverageSet(current: number, max = 20): number[] {
  const own = Math.round(current * 10) / 10;
  const steps = STEPS.filter((x) => x <= Math.max(max, 2) && Math.abs(x - own) > 0.05);
  const near = [...steps].sort((a, b) => Math.abs(Math.log(a / own)) - Math.abs(Math.log(b / own)) || a - b).slice(0, 2);
  return [...new Set([...(own > 0 ? [own] : []), ...near])].sort((a, b) => a - b);
}

/**
 * The calculator chips for a position, in the order they are offered: close
 * half, compare leverage (only when its margin is known) and the stress test
 * (account-wide with two or more positions open).
 * `q` turns a string key into its words (strings.ts).
 */
export function calcChips(p: CalcPosition | null, openCount: number, q: (key: "calc.chipHalf" | "calc.chipLeverage" | "calc.chipStress" | "calc.chipStressAll") => string): CalcChip[] {
  if (!p || !(p.leverage > 0)) return [];
  const base = { position_id: p.id, market: p.market };
  const out: CalcChip[] = [{ key: "half", question: q("calc.chipHalf"), request: { kind: "partial_close", position_id: p.id, close_pct: 50 }, ...base }];
  if (p.collateral_usd !== null && p.collateral_usd > 0) {
    out.push({
      key: "leverage",
      question: q("calc.chipLeverage"),
      request: { kind: "compare_leverage", market: p.market, side: p.side, margin_usd: p.collateral_usd, leverages: leverageSet(p.leverage) },
      ...base,
    });
  }
  out.push(
    openCount >= 2
      ? { key: "stress", question: q("calc.chipStressAll"), request: { kind: "stress" }, ...base }
      : { key: "stress", question: q("calc.chipStress"), request: { kind: "stress", position_id: p.id }, ...base },
  );
  return out;
}

/**
 * The chips on screen with calculator chips worked in, never more than there
 * were (or `max` when there were fewer): `swap` names the chips a calculator
 * chip takes the place of, in order; any calculator chips left fill empty
 * places up to `max`. Chips already on screen are not repeated.
 */
export function withCalcChips(chips: string[], calc: CalcChip[], swap: string[], max: number): string[] {
  const left = calc.filter((c) => !chips.includes(c.question));
  const out = chips.map((x) => (swap.includes(x) && left.length > 0 ? left.shift()!.question : x));
  while (out.length < max && left.length > 0) out.push(left.shift()!.question);
  return out;
}
