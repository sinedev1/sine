/**
 * Pure helpers for the order screen's one continuous flow (entry, review,
 * working, done and the plan), covered by test/order-flow.test.mjs.
 *
 * - orderLayout: how the height the screen actually gets (a modal card on a
 *   phone, a small phone, the web frame) is shared between the amount at the
 *   top and the controls at the bottom. The pad keys shrink to 44pt at the
 *   least and the amount scales; nothing overlaps.
 * - quickPlan: the one-tap "I'm wrong if…" choices after a fill, as the
 *   figure they show and the plan they save (PUT /positions/:id/thesis).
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

/** A long amount steps down so it always fits on one line. */
export function amountFont(base: number, digits: number): number {
  if (digits <= 5) return base;
  if (digits <= 7) return Math.round(base * 0.82);
  return Math.round(base * 0.68);
}

/* ------------------------------------------------------------------ the plan after a fill */

export type QuickWrong = "move5" | "move10" | "week";
export const QUICK_WRONG: QuickWrong[] = ["move5", "move10", "week"];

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
  return { price: againstPrice(target, w === "move5" ? 0.05 : 0.1), day: null };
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
    const price = againstPrice(target, w === "move5" ? 0.05 : 0.1);
    invalidations = [{ type: "price_level", params: { price, direction: long ? "below" : "above" } } as InvalidationInput];
    what = t(long ? "flow.whatDown" : "flow.whatUp", { market: target.market, price: fmt(price) });
  }
  const reasoning = t("flow.quickWhy", { side: long ? t("app.sideLongFirst") : t("app.sideShortFirst"), market: target.market, entry: fmt(target.entry_price), what });
  return { reasoning, horizon: null, target: null, invalidations } as ThesisInput;
}
