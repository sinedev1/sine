/**
 * How the agent thread treats time and repetition. Pure functions, no React:
 * covered by test/chat-thread.test.mjs.
 *
 * - Every alert and every answer with figures is a snapshot from a time
 *   (`clockTime`); old messages are never rewritten.
 * - Alerts: a critical one (liquidation distance, a line in the plan reached,
 *   liquidated) is set apart from observations; an alert repeated word for
 *   word for the same position is shown once; an older alert of the same kind
 *   for the same position is "earlier"; one about a position that is no
 *   longer open is "closed".
 * - "Write a plan" shows at most once per position in the thread: on the
 *   newest reply that offers it, and only while that position is open
 *   without a plan.
 * - "Challenge my plan" shows at most once per position in the thread: on
 *   the position card of the newest reply that has one, while that position
 *   is open with a plan.
 * - The first questions offered follow the state of the trader's position.
 */

/** What the thread needs from an alert (a subset of AgentMessage). */
export type AlertLike = {
  id: string;
  kind: string;
  severity: string | null;
  position_id: string | null;
  body: string;
  created_at: string;
  evidence?: Record<string, unknown> | null;
};

/** What the thread needs from an open position. */
export type OpenLike = { id: string; opened_at: string | null; has_thesis: boolean; liquidation_distance_pct: number | null };

export type AlertState = "current" | "earlier" | "closed";

const CRITICAL = new Set(["liq_distance", "invalidation_hit", "liquidated"]);

const ms = (iso: string | null | undefined): number => {
  const v = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(v) ? v : 0;
};

/** Actionable risk: close to liquidation, a line in the plan reached, liquidated. */
export const isCritical = (m: Pick<AlertLike, "kind" | "severity">): boolean => CRITICAL.has(m.kind) || m.severity === "high";

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The key figure of a liquidation alert as it was when the alert was written:
 * distance (percent) and liquidation price, from the trigger's snapshot.
 */
export function alertFigure(m: Pick<AlertLike, "kind" | "evidence">): { pct: number; price: number | null } | null {
  if (m.kind !== "liq_distance") return null;
  const pos = obj(obj(obj(obj(m.evidence)?.trigger)?.data_snapshot)?.position);
  const pct = num(pos?.liq_distance_pct);
  return pct === null ? null : { pct, price: num(pos?.liq_price) };
}

/**
 * The alerts to show, oldest first, and the state of each. An alert with the
 * same kind, position and words as a newer one is dropped. `open` is null
 * while the positions are not known yet (nothing is called closed then).
 */
export function alertStates<A extends AlertLike>(alerts: A[], open: OpenLike[] | null): { shown: A[]; state: Map<string, AlertState> } {
  // newest first; alerts at the same time keep their given order once reversed back
  const newestFirst = [...alerts].sort((a, b) => ms(a.created_at) - ms(b.created_at)).reverse();
  const words = new Set<string>();
  const kinds = new Set<string>();
  const shown: A[] = [];
  const state = new Map<string, AlertState>();
  for (const a of newestFirst) {
    const who = a.position_id ?? "";
    const same = `${a.kind}|${who}|${a.body.trim()}`;
    if (who && words.has(same)) continue;
    words.add(same);
    let st: AlertState = "current";
    if (who) {
      const kind = `${a.kind}|${who}`;
      if (kinds.has(kind)) st = "earlier";
      kinds.add(kind);
      if (open) {
        const p = open.find((x) => x.id === who);
        // a venue id can come back for a new position: an alert from before it opened is about the old one
        if (!p || (p.opened_at && ms(a.created_at) < ms(p.opened_at))) st = "closed";
      }
    }
    state.set(a.id, st);
    shown.push(a);
  }
  return { shown: shown.reverse(), state };
}

/** What the thread needs from an agent reply. */
export type ReplyLike = {
  id: string;
  role: "user" | "assistant";
  cards: { type: string; position_id?: string | null }[];
  actions: { type: string; position_id?: string; draft?: unknown }[];
};

/**
 * For each reply, the positions it shows "Write a plan" for: each open
 * position without a plan once, on the newest reply that offers it (a
 * write_plan action, or a position card for it).
 */
export function planHosts(messages: ReplyLike[], open: OpenLike[] | null): Map<string, string[]> {
  const host = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    const ids = new Set<string>();
    // a drafted plan ("Turn this into a plan") is its own button, not the thread's "Write a plan"
    const offers = (a: ReplyLike["actions"][number]) => a.type === "write_plan" && !!a.position_id && !a.draft;
    for (const a of m.actions) if (offers(a)) ids.add(a.position_id!);
    for (const c of m.cards) if (c.type === "position" && c.position_id) ids.add(c.position_id);
    for (const id of ids) {
      const p = open?.find((x) => x.id === id);
      const offered = m.actions.some((a) => offers(a) && a.position_id === id);
      // open without a plan; while positions are unknown, only where the agent itself offered it
      if (open ? p && !p.has_thesis : offered) host.set(id, m.id);
    }
  }
  const out = new Map<string, string[]>();
  for (const [pid, mid] of host) out.set(mid, [...(out.get(mid) ?? []), pid]);
  return out;
}

/**
 * For each reply, the positions its position card shows "Challenge my plan"
 * for: each open position with a plan once, on the newest reply with a card
 * for it. Nothing while the positions are not known.
 */
export function challengeHosts(messages: ReplyLike[], open: OpenLike[] | null): Map<string, string[]> {
  const host = new Map<string, string>();
  if (!open) return new Map();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const c of m.cards) if (c.type === "position" && c.position_id && open.some((p) => p.id === c.position_id && p.has_thesis)) host.set(c.position_id, m.id);
  }
  const out = new Map<string, string[]>();
  for (const [pid, mid] of host) out.set(mid, [...(out.get(mid) ?? []), pid]);
  return out;
}

/** Liquidation distance (percent) at or under which the starters ask about liquidation. */
export const NEAR_LIQ_PCT = 10;

/** String keys of the first questions offered, from the state of the trader's newest open position. */
export function starterKeys(p: OpenLike | null): string[] {
  if (!p) return ["chat.sMoving", "chat.sTopTraders", "chat.sFunding"];
  const near = p.liquidation_distance_pct !== null && p.liquidation_distance_pct <= NEAR_LIQ_PCT;
  return [
    ...(near ? ["chat.sLiq", "chat.sMove1"] : ["chat.sHow"]),
    p.has_thesis ? "chat.sLine" : "chat.sPlan",
    ...(near ? [] : ["chat.sMove1"]),
    "chat.sFundingCost",
  ].slice(0, 4);
}

/** True when the text states a figure: such an answer is shown with the time it was written. */
export const hasFigures = (text: string): boolean => /\d/.test(text);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "6:44 PM" today, "Dec 4, 6:44 PM" on another day (local time). Empty for a bad time. */
export function clockTime(iso: string | null | undefined, now: Date = new Date()): string {
  const v = ms(iso);
  if (!v) return "";
  const d = new Date(v);
  const h = d.getHours();
  const t = `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? t : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${t}`;
}
