/**
 * Pure helpers for the order screen's one continuous flow (entry, review,
 * working, done and the plan), covered by test/order-flow.test.mjs.
 *
 * - orderLayout: how the height the screen actually gets (a modal card on a
 *   phone, a small phone, the web frame) is shared between the amount at the
 *   top and the controls at the bottom. The pad keys shrink to 44pt at the
 *   least and the amount scales; nothing overlaps.
 * - scenariosFit, scenarioRows: "Understand this trade" on the review stage:
 *   whether the scenarios table fits open, and the rows it shows.
 * - quickPlan, quickChoices: the one-tap "I'm wrong if…" choices after a
 *   fill (never a line liquidation reaches first), as the figure they show
 *   and the plan they save (PUT /positions/:id/thesis).
 * - playbookFacts: what a playbook choice shows for the new position.
 */
import type { InvalidationInput, ThesisInput } from "../api/types";
import { priceDecimals } from "./markets";
import { t } from "../strings";

/* ------------------------------------------------------------------ layout */

/** The fixed parts of the lower region, in points. */
export const LAYOUT = {
  /** available and leverage, on one row */
  row: 44,
  chips: 44,
  /** the big button */
  button: 64,
  /** space between the row, the chips, the pad and the button */
  gap: 8,
  /** a pad key's own padding, top and bottom together */
  keyPad: 8,
  keyMin: 44,
  keyMax: 60,
  /** the least the amount block needs: the side switch, the label, a 40pt amount and the line under it */
  topMin: 176,
  /** above this the amount block gets no more; the rest goes to the keys */
  topIdeal: 260,
  amountMin: 40,
  amountMax: 66,
} as const;

export type OrderLayout = {
  /** height of one pad key */
  keyH: number;
  /** the amount block (side switch, amount, the line under it) */
  topH: number;
  /** the lower region: the row, chips, pad and button (review and done use the same height) */
  bottomH: number;
  /** font size of the big amount */
  amountSize: number;
  /** too short even at the smallest keys: the screen scrolls instead of overlapping */
  scroll: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The lower region's height for a key height. */
export const bottomFor = (keyH: number) => LAYOUT.row + LAYOUT.chips + LAYOUT.button + 3 * LAYOUT.gap + 4 * (keyH + LAYOUT.keyPad);

/** Share `h` (the height below the header) between the amount block and the controls. */
export function orderLayout(h: number): OrderLayout {
  const height = Math.max(0, Math.floor(h));
  // the keys take what is left after the amount block's ideal height, within 44 to 60
  const spare = height - LAYOUT.topIdeal - bottomFor(0);
  const keyH = Math.floor(clamp(spare / 4 - LAYOUT.keyPad, LAYOUT.keyMin, LAYOUT.keyMax));
  const bottomH = bottomFor(keyH);
  const scroll = height - bottomH < LAYOUT.topMin;
  const topH = scroll ? LAYOUT.topMin : height - bottomH;
  // the amount grows with the room above the controls
  const amountSize = Math.round(clamp(LAYOUT.amountMin + ((topH - LAYOUT.topMin) / (LAYOUT.topIdeal - LAYOUT.topMin)) * (LAYOUT.amountMax - LAYOUT.amountMin), LAYOUT.amountMin, LAYOUT.amountMax));
  return { keyH, topH, bottomH, amountSize, scroll };
}

/* ------------------------------------------------------------------ review: "Understand this trade" */

/**
 * Heights on the review stage, in points, for deciding whether the scenarios
 * table can sit open under the figures without the region scrolling. They
 * match ReviewPanel: a figure row is a 20pt line plus its padding, the footer
 * is the note, the gap and the big button.
 */
export const REVIEW = {
  /** one figure row (6 of them), tight and roomy */
  figureTight: 37,
  figure: 45,
  figureRows: 6,
  /** the figures card's own vertical padding, tight and roomy */
  cardPadTight: 8,
  cardPad: 16,
  /** the note line, the gap, the button and the space above them (measured at 375x667) */
  footer: 112,
  /** the block's margin, its heading line and the gaps inside it */
  head: 12 + 20 + 8,
  /** a two-line sentence (the account line) */
  line2: 40 + 8,
  /** one reminder on its sand note */
  reminder: 40 + 16 + 8,
  /** the table: its column heads, three rows of two lines each and the note under them */
  table: 24 + 3 * 48 + 32,
  /** "See the scenarios", when the table folds away */
  disclosure: 44,
} as const;

/** Whether the scenarios table fits open on the review stage; otherwise it sits behind "See the scenarios". */
export function scenariosFit(o: { bottomH: number; tight: boolean; account: boolean; reminders: number }): boolean {
  const figures = REVIEW.figureRows * (o.tight ? REVIEW.figureTight : REVIEW.figure) + (o.tight ? REVIEW.cardPadTight : REVIEW.cardPad);
  // the sentence sits under the amount, not here; the rules sit above the figures
  const block = REVIEW.head + (o.account ? REVIEW.line2 : 0) + o.reminders * REVIEW.reminder + REVIEW.table;
  return figures + block + REVIEW.footer <= o.bottomH;
}

export type ScenarioLike = { move_pct: number; pnl_usd: number; roe_pct: number; beyond_liquidation: boolean };
export type ScenarioCell = { usd: string; pct: string; beyond: boolean; sign: 1 | -1 | 0 };
export type ScenarioRow = { move: string; favour: ScenarioCell | null; against: ScenarioCell | null };

const MINUS = "−";
const signOf = (v: number): 1 | -1 | 0 => (v > 0.0049 ? 1 : v < -0.0049 ? -1 : 0);

/** "+$10.00", "−$25.50": always signed, typographic minus. */
export function signedUsd(v: number): string {
  const sg = signOf(v);
  const abs = Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sg > 0 ? "+" : sg < 0 ? MINUS : ""}$${abs}`;
}

/** A percent of margin: "+10%", "−2.5%", whole numbers from 10% up. */
export function signedPct(v: number): string {
  const sg = signOf(v);
  const a = Math.abs(v);
  const txt = a >= 10 ? String(Math.round(a)) : String(Math.round(a * 10) / 10);
  return `${sg > 0 ? "+" : sg < 0 ? MINUS : ""}${txt}%`;
}

/** The scenarios as table rows, 1% then 2% then 5%: the move, what it does in your favour and against you. Moves the answer does not have are left out. */
export function scenarioRows(scenarios: ScenarioLike[]): ScenarioRow[] {
  const cell = (s: ScenarioLike | undefined): ScenarioCell | null =>
    s ? { usd: signedUsd(s.pnl_usd), pct: signedPct(s.roe_pct), beyond: s.beyond_liquidation, sign: signOf(s.pnl_usd) } : null;
  const sizes = [...new Set(scenarios.map((s) => Math.abs(s.move_pct)))].filter((m) => m > 0).sort((a, b) => a - b);
  return sizes
    .map((m) => ({
      move: `${m}%`,
      favour: cell(scenarios.find((s) => s.move_pct === m)),
      against: cell(scenarios.find((s) => s.move_pct === -m)),
    }))
    .filter((r) => r.favour || r.against);
}

/** A long amount steps down so it always fits on one line. */
export function amountFont(base: number, digits: number): number {
  if (digits <= 5) return base;
  if (digits <= 7) return Math.round(base * 0.82);
  return Math.round(base * 0.68);
}

/* ------------------------------------------------------------------ the plan after a fill */

export type QuickWrong = "move2" | "move5" | "move10" | "week";
/** The usual choices; "move2" only stands in for a 5% line that liquidation would reach first. */
export const QUICK_WRONG: QuickWrong[] = ["move5", "move10", "week"];
export const QUICK_PCT: Record<Exclude<QuickWrong, "week">, number> = { move2: 0.02, move5: 0.05, move10: 0.1 };

export type PlanTargetLike = { market: string; side: "long" | "short"; entry_price: number };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 12" */
export const dayText = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;

/** The price line a move of `pct` against the position sits at, rounded as the market's prices are. */
export function againstPrice(target: PlanTargetLike, pct: number): number {
  const raw = target.entry_price * (target.side === "long" ? 1 - pct : 1 + pct);
  return Number(raw.toFixed(priceDecimals(raw)));
}

/** What a choice shows beside it: the price it means, or the day a week from now. */
export function quickFigure(w: QuickWrong, target: PlanTargetLike, now: Date): { price: number | null; day: string | null } {
  if (w === "week") return { price: null, day: dayText(new Date(now.getTime() + 7 * 24 * 3600 * 1000)) };
  return { price: againstPrice(target, QUICK_PCT[w]), day: null };
}

/** Whether a price line against the position sits at or past its liquidation price (liquidation would come first). */
export function beyondLiquidation(side: "long" | "short", line: number, liquidation: number | null | undefined): boolean {
  if (liquidation == null || !Number.isFinite(liquidation) || liquidation <= 0) return false;
  return side === "long" ? line <= liquidation : line >= liquidation;
}

/**
 * The one-tap choices for this position: never a price line that liquidation
 * reaches first (a 5% line on a 20× position). When the 5% line is past it,
 * a 2% line takes its place if that one is not.
 */
export function quickChoices(target: PlanTargetLike, liquidation: number | null | undefined): QuickWrong[] {
  const ok = (w: Exclude<QuickWrong, "week">) => !beyondLiquidation(target.side, againstPrice(target, QUICK_PCT[w]), liquidation);
  const out: QuickWrong[] = [];
  if (ok("move5")) out.push("move5");
  else if (ok("move2")) out.push("move2");
  if (ok("move10")) out.push("move10");
  out.push("week");
  return out;
}

/** What a playbook choice shows for this position: its price line (from a move against) or its day, and the plain facts that matter here. */
export function playbookFacts(
  wrongIf: { type: string; params?: Record<string, unknown> }[],
  maxLeverage: number | null,
  target: PlanTargetLike & { leverage: number | null; liquidation: number | null },
  now: Date,
): { price: number | null; day: string | null; beyondLiq: boolean; overCeiling: boolean } {
  const move = wrongIf.find((w) => w.type === "move_against");
  const time = wrongIf.find((w) => w.type === "time_elapsed");
  const pct = Number(move?.params?.pct);
  const hours = Number(time?.params?.hours);
  const price = Number.isFinite(pct) && pct > 0 ? againstPrice(target, pct / 100) : null;
  const day = price === null && Number.isFinite(hours) && hours > 0 ? dayText(new Date(now.getTime() + hours * 3600 * 1000)) : null;
  return {
    price,
    day,
    beyondLiq: price !== null && beyondLiquidation(target.side, price, target.liquidation),
    overCeiling: maxLeverage !== null && target.leverage !== null && target.leverage > maxLeverage,
  };
}

/**
 * The plan one tap saves. The words are the trader's choice said plainly
 * (the plan needs a line of reasoning), the condition is the same one the
 * full plan sheet would make from it: a price line from the real entry, or a week.
 */
export function quickPlan(w: QuickWrong, target: PlanTargetLike, fmt: (v: number) => string): ThesisInput {
  const long = target.side === "long";
  let invalidations: InvalidationInput[];
  let what: string;
  if (w === "week") {
    invalidations = [{ type: "time_elapsed", params: { hours: 168 } } as InvalidationInput];
    what = t("flow.whatWeek");
  } else {
    const price = againstPrice(target, QUICK_PCT[w]);
    invalidations = [{ type: "price_level", params: { price, direction: long ? "below" : "above" } } as InvalidationInput];
    what = t(long ? "flow.whatDown" : "flow.whatUp", { market: target.market, price: fmt(price) });
  }
  const reasoning = t("flow.quickWhy", { side: long ? t("app.sideLongFirst") : t("app.sideShortFirst"), market: target.market, entry: fmt(target.entry_price), what });
  return { reasoning, horizon: null, target: null, invalidations } as ThesisInput;
}
