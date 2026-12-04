/**
 * STUBS for milestone 3 routes that are not in backend/openapi.json yet.
 * One file, typed to the shapes the screens need. Each stub is built from real
 * endpoints where it can (GET /triggers, /portfolio, /positions, /thesis,
 * /markets) with plain templates, and is marked `stub: true` so the screens can
 * say so. When the backend route lands: regenerate schema.d.ts, replace the
 * function body with the api call, and delete the template.
 *
 *   GET  /agent/feed                       -> agentFeed()
 *   POST /agent/messages/:id/dismiss       -> dismissMessage()
 *   GET  /positions/:id/close/checkin      -> closeCheckin()
 *   GET  /portfolio (reframed)             -> reframedPortfolio()
 *   GET  /digests/latest                   -> latestRecap()
 */
import { api } from "./client";
import type { MarketDetail, Position, Thesis, Trigger } from "./types";
import { getJson, setJson } from "../lib/storage";

export type Severity = "high" | "medium" | "low";

export type AgentMessage = {
  id: string;
  kind: string;
  severity: Severity;
  position_id: string | null;
  market: string | null;
  /** one short line */
  title: string;
  /** two to four plain sentences: what happened, how it relates to the plan, the facts */
  body: string;
  created_at: string;
  /** the data points the message is based on */
  evidence: Record<string, unknown>;
  dismissed: boolean;
};

export type AgentFeed = { messages: AgentMessage[]; stub: boolean };

export type CloseCheckin = {
  position_id: string;
  /** the user's own words, or null when no plan was recorded */
  thesis: string | null;
  invalidations: { label: string; status: "active" | "hit" | "cleared"; evaluated: boolean }[];
  any_hit: boolean;
  /** how common a move like today's is: the API's own sentence */
  move_sentence: string | null;
  /** what has changed since entry, plain lines */
  changed: string[];
  stub: boolean;
};

export type ReframedPosition = {
  position: Position;
  horizon_class: "short" | "medium" | "long" | null;
  horizon_ends_at: string | null;
  /** result over the plan's horizon so far, as percent of margin */
  pnl_pct: number | null;
  /** today's move against the market's typical day: "a 2.1% move; a typical day is 3.4%" */
  typical_daily_move_pct: number | null;
  move_24h_pct: number | null;
  liquidation_distance_pct: number | null;
};

export type ReframedPortfolio = {
  equity_usd: number;
  starting_balance_usd: number | null;
  total_pnl_usd: number | null;
  total_pnl_pct: number | null;
  /** positions with a long horizon, reported at portfolio level only */
  long_term: ReframedPosition[];
  active: ReframedPosition[];
  stub: boolean;
};

export type Recap = {
  period: "daily" | "weekly";
  from: string;
  to: string;
  /** one result for the whole period */
  result_usd: number | null;
  closed_count: number;
  opened_count: number;
  plans: { market: string; side: "long" | "short"; status: "on_plan" | "invalidated" | "horizon_reached" | "no_plan"; line: string }[];
  attention: string[];
  stub: boolean;
};

/* ------------------------------------------------------------------ feed */

const DISMISSED = "feedDismissed";

const TRIGGER_TITLES: Record<string, string> = {
  invalidation_hit: "A line in your plan was crossed",
  liq_distance: "Price is near the closing line",
  liquidated: "A position closed on its own",
  funding_extreme: "The pull to centre is unusually strong",
  oi_shift: "Open interest moved sharply",
  horizon_reached: "Your plan's time is up",
  abnormal_move: "A larger move than usual",
  overtrading: "More trades than your usual pace",
  close_in_drawdown: "A close while down",
};

const num = (v: unknown, d = 2) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(d) : null);

/** Template text from a trigger's own data snapshot. Facts only, no advice. */
function messageFrom(t: Trigger): AgentMessage {
  const d = t.data_snapshot ?? {};
  const market = (d.market as string) ?? (d.symbol as string) ?? null;
  const lines: string[] = [];
  switch (t.kind) {
    case "liq_distance":
      if (num(d.distance_pct, 1)) lines.push(`${market ?? "The"} price is ${num(d.distance_pct, 1)}% from where the position closes on its own.`);
      if (num(d.liquidation_price)) lines.push(`That line is at $${num(d.liquidation_price)}.`);
      break;
    case "invalidation_hit":
      lines.push("One of the conditions you said would prove the idea wrong has happened.");
      break;
    case "abnormal_move":
      if (num(d.change_24h_pct)) lines.push(`${market} moved ${num(Math.abs(Number(d.change_24h_pct)))}% in 24 hours.`);
      if (typeof d.sentence === "string") lines.push(d.sentence);
      break;
    case "funding_extreme":
      if (num(d.percentile, 0)) lines.push(`Funding is at the ${num(d.percentile, 0)}th percentile of its last 30 days.`);
      break;
    case "horizon_reached":
      lines.push("The time you gave this idea has passed. The position is still open.");
      break;
    case "overtrading":
      if (num(d.trades, 0)) lines.push(`${num(d.trades, 0)} opens and closes in the last few hours, more than your usual pace.`);
      break;
    default:
      break;
  }
  if (lines.length === 0) lines.push(t.notify_reason ?? "Recorded by the agent.");
  return {
    id: t.id,
    kind: t.kind,
    severity: (["high", "medium", "low"].includes(t.severity) ? t.severity : "low") as Severity,
    position_id: t.position_id,
    market,
    title: TRIGGER_TITLES[t.kind] ?? "A note from the agent",
    body: lines.join(" "),
    created_at: t.fired_at,
    evidence: d,
    dismissed: false,
  };
}

/** STUB for GET /agent/feed: notifying triggers from GET /triggers, as template messages. */
export async function agentFeed(): Promise<AgentFeed> {
  const [{ triggers }, dismissed] = await Promise.all([api.triggers(50), getJson<string[]>(DISMISSED)]);
  const gone = new Set(dismissed ?? []);
  const messages = triggers
    .filter((t) => t.kind !== "normal_move")
    .map(messageFrom)
    .map((m) => ({ ...m, dismissed: gone.has(m.id) }));
  return { messages, stub: true };
}

/** STUB for POST /agent/messages/:id/dismiss: remembered on this device. */
export async function dismissMessage(id: string): Promise<void> {
  const list = (await getJson<string[]>(DISMISSED)) ?? [];
  if (!list.includes(id)) await setJson(DISMISSED, [...list, id].slice(-200));
}

/* ------------------------------------------------------------------ check-in */

const sideWord = (p: Position) => (p.side === "long" ? "crest" : "trough");

export function invalidationLabel(i: { type: string; params: Record<string, unknown> }, market: string): string {
  const p = i.params;
  switch (i.type) {
    case "price_level":
      return `${market} ${p.direction === "above" ? "at or above" : "at or below"} $${num(p.price) ?? p.price}`;
    case "time_elapsed": {
      const h = Number(p.hours);
      return h >= 48 && h % 24 === 0 ? `${h / 24} days pass` : `${h} hours pass`;
    }
    case "funding_above":
      return `Funding above ${p.rate_pct}% per ${p.per_hours ?? 8} hours`;
    case "oi_drop":
      return `Open interest falls ${p.pct}% in ${p.window ?? "24h"}`;
    case "custom_text":
      return String(p.text ?? "");
    default:
      return i.type;
  }
}

/**
 * STUB for GET /positions/:id/close/checkin. Built from the stored thesis, the
 * position and the market's own move sentence. Requested in parallel with the
 * close and never awaited by it.
 */
export async function closeCheckin(position: Position): Promise<CloseCheckin | null> {
  // the check-in is only for a close while down
  if (position.unrealized_pnl_usd === null || position.unrealized_pnl_usd >= 0) return null;
  const [th, market] = await Promise.all([
    api.thesis(position.id).catch(() => ({ thesis: null as Thesis | null })),
    api.market(position.market).catch(() => null as MarketDetail | null),
  ]);
  const thesis = th.thesis;
  const invalidations = (thesis?.invalidations ?? []).map((i) => ({ label: invalidationLabel(i, position.market), status: i.status, evaluated: i.evaluated }));
  const anyHit = invalidations.some((i) => i.status === "hit");
  const changed: string[] = [];
  if (position.mark_price !== null) {
    const movePct = ((position.mark_price - position.entry_price) / position.entry_price) * 100;
    changed.push(`${position.market} is ${movePct >= 0 ? "up" : "down"} ${Math.abs(movePct).toFixed(2)}% since you rode the ${sideWord(position)}.`);
  }
  if (position.liquidation_distance_pct !== null) changed.push(`The closing line is ${position.liquidation_distance_pct.toFixed(1)}% away.`);
  if (thesis?.horizon_ends_at) {
    const left = Date.parse(thesis.horizon_ends_at) - Date.now();
    changed.push(left > 0 ? `Your plan has ${Math.ceil(left / 86_400_000)} days left.` : "The time you gave this idea has passed.");
  }
  return {
    position_id: position.id,
    thesis: thesis?.reasoning ?? null,
    invalidations,
    any_hit: anyHit,
    move_sentence: market?.volatility.move_24h.sentence ?? null,
    changed,
    stub: true,
  };
}

/* ------------------------------------------------------------------ reframed portfolio */

/** STUB for the reframed GET /portfolio: the plain portfolio plus theses and the markets' typical moves. */
export async function reframedPortfolio(): Promise<ReframedPortfolio> {
  const [pf, markets] = await Promise.all([api.portfolio(), api.markets().catch(() => null)]);
  const open = pf.positions.filter((p) => p.status === "open");
  const theses = await Promise.all(open.map((p) => (p.has_thesis ? api.thesis(p.id).then((r) => r.thesis).catch(() => null) : Promise.resolve(null))));
  const rows: ReframedPosition[] = open.map((p, i) => {
    const m = markets?.markets.find((x) => x.symbol === p.market);
    return {
      position: p,
      horizon_class: p.horizon_class,
      horizon_ends_at: theses[i]?.horizon_ends_at ?? null,
      pnl_pct: p.unrealized_pnl_pct,
      typical_daily_move_pct: m?.typical_daily_move_pct ?? null,
      move_24h_pct: m?.change_24h_pct ?? null,
      liquidation_distance_pct: p.liquidation_distance_pct,
    };
  });
  return {
    equity_usd: pf.account.equity_usd,
    starting_balance_usd: pf.account.starting_balance_usd,
    total_pnl_usd: pf.account.total_pnl_usd,
    total_pnl_pct: pf.account.total_pnl_pct,
    long_term: rows.filter((r) => r.horizon_class === "long"),
    active: rows.filter((r) => r.horizon_class !== "long"),
    stub: true,
  };
}

/* ------------------------------------------------------------------ recap */

/** STUB for GET /digests/latest: the last 7 (or 1) days from positions and theses. */
export async function latestRecap(period: "daily" | "weekly"): Promise<Recap> {
  const days = period === "daily" ? 1 : 7;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const inPeriod = (s: string | null) => !!s && Date.parse(s) >= from.getTime();
  const [{ positions }, feed] = await Promise.all([api.positions("all"), agentFeed().catch(() => null)]);
  const closed = positions.filter((p) => p.status !== "open" && inPeriod(p.closed_at));
  const opened = positions.filter((p) => inPeriod(p.opened_at));
  const realized = closed.reduce((s, p) => s + (p.realized_pnl_usd ?? 0), 0);
  const open = positions.filter((p) => p.status === "open");
  const theses = await Promise.all(open.map((p) => (p.has_thesis ? api.thesis(p.id).then((r) => r.thesis).catch(() => null) : Promise.resolve(null))));
  const plans = open.map((p, i) => {
    const t = theses[i];
    const hit = t?.invalidations.some((x) => x.status === "hit") ?? false;
    const over = !!t?.horizon_ends_at && Date.parse(t.horizon_ends_at) <= Date.now();
    const status: Recap["plans"][number]["status"] = !t ? "no_plan" : hit ? "invalidated" : over ? "horizon_reached" : "on_plan";
    const line =
      status === "no_plan"
        ? "No plan recorded."
        : status === "invalidated"
          ? "A condition you set has happened."
          : status === "horizon_reached"
            ? "The time you gave it has passed."
            : "Nothing in your plan has happened yet.";
    return { market: p.market, side: p.side, status, line };
  });
  const attention = (feed?.messages ?? []).filter((m) => !m.dismissed && m.severity === "high" && inPeriod(m.created_at)).map((m) => m.title);
  return {
    period,
    from: from.toISOString(),
    to: to.toISOString(),
    result_usd: closed.length || open.length ? realized + open.reduce((s, p) => s + (p.unrealized_pnl_usd ?? 0), 0) : null,
    closed_count: closed.length,
    opened_count: opened.length,
    plans,
    attention,
    stub: true,
  };
}
