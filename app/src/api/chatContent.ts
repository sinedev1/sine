/**
 * What an agent reply can carry beside its words: up to four small cards
 * (a market, one of the trader's positions, a facts card with a position's,
 * a scenario's or funding figures as they were when the reply was written, a
 * calculator's table) and up to two actions (open a market, open the order
 * screen with figures filled in, write a plan, possibly from a drafted plan).
 *
 * The backend is adding these fields; until schema.d.ts is regenerated they
 * are typed here and read defensively. A missing or malformed field reads as
 * an empty list, a card or action of a type this app does not know is left
 * out, and a missing number is null (shown as nothing, never as 0).
 * Pure functions, no React: covered by test/chat-content.test.mjs.
 */
export type Side = "long" | "short";

export type MarketCard = {
  type: "market";
  symbol: string;
  name: string;
  price_usd: number | null;
  change_24h_pct: number | null;
  funding_rate_pct: number | null;
};

export type PositionCard = {
  type: "position";
  position_id: string;
  market: string;
  side: Side;
  leverage: number;
  move_since_entry_pct: number | null;
  liquidation_distance_pct: number | null;
};

/** One figure on a facts card: built by the backend as text (with − and ×), so the app only lays it out. */
export type FactRow = {
  label: string;
  value: string;
  sub: string | null;
  tone: "gain" | "loss" | "risk" | null;
  /** a profit, loss or money result: left out while the trader hides P&L */
  pnl: boolean;
};

/**
 * Figures for a position, a scenario or funding cost, as they were at `as_of`:
 * a snapshot that never updates (the position card beside it is the live one).
 */
export type FactsCard = {
  type: "facts";
  kind: "position" | "scenario" | "funding";
  title: string;
  position_id: string | null;
  market: string;
  side: Side | null;
  rows: FactRow[];
  warning: string | null;
  note: string | null;
  /** ISO time the figures were read; null when missing */
  as_of: string | null;
};

/** One row of a calculator table: already formatted by the backend's code. */
export type CalcRow = {
  label: string;
  cells: string[];
  tone: "calm" | "notice" | "warn" | null;
  /** a profit, loss or money result: left out while the trader hides P&L */
  pnl: boolean;
};

export type CalcKind = "compare_leverage" | "partial_close" | "funding_cost" | "stress";

/**
 * A calculator's answer (POST /agent/calc, or a chat reply that used one): a
 * small table worked out in code, drawn as it comes. `columns` heads the cells
 * (one more when it also heads the row labels); `note` carries the assumptions.
 */
export type CalcResult = {
  kind: CalcKind | string;
  title: string;
  columns: string[];
  rows: CalcRow[];
  note: string | null;
  /** ISO time the figures were read; null when missing */
  as_of: string | null;
};

export type CalcCard = { type: "calc" } & CalcResult;

export type ChatCard = MarketCard | PositionCard | FactsCard | CalcCard;

export type OpenMarketAction = { type: "open_market"; label: string; symbol: string };
export type DraftOrderAction = { type: "draft_order"; label: string; symbol: string; side: Side; leverage: number | null; margin_usd: number | null };
/** A plan sine could draft from what the trader said: opens the plan sheet filled in; saved only when the trader confirms there. */
export type PlanDraft = { text: string; wrong_if: { type: string; params: Record<string, unknown> }[]; hold_hours: number | null };
export type WritePlanAction = { type: "write_plan"; label: string; position_id: string; draft: PlanDraft | null };

/** The agent understood a request to watch something: the trader confirms before it is saved (api/watches.ts). */
export type ConfirmWatchAction = { type: "confirm_watch"; label: string; watch: WatchDraft };

export type ChatAction = OpenMarketAction | DraftOrderAction | WritePlanAction | ConfirmWatchAction;

export const MAX_CARDS = 4;
const MAX_ROWS = 10;
const MAX_CALC_ROWS = 12;
const MAX_CALC_COLS = 4;
export const MAX_ACTIONS = 2;
export const MAX_SUGGESTIONS = 3;
const MAX_LABEL = 40;
const MAX_SUGGESTION = 120;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
/** a finite number, else null */
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** a non-empty trimmed string, else null */
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const symbolOf = (v: unknown): string | null => {
  const x = str(v);
  return x && /^[A-Za-z0-9._-]{1,20}$/.test(x) ? x.toUpperCase() : null;
};
const sideOf = (v: unknown): Side | null => (v === "long" || v === "short" ? v : null);
const label = (v: unknown): string | null => {
  const x = str(v);
  return x ? (x.length > MAX_LABEL ? `${x.slice(0, MAX_LABEL - 1).trimEnd()}…` : x) : null;
};

/** One card, or null when it is malformed or of a type this app does not know. */
export function parseCard(raw: unknown): ChatCard | null {
  const o = obj(raw);
  if (!o) return null;
  if (o.type === "market") {
    const symbol = symbolOf(o.symbol);
    if (!symbol) return null;
    return {
      type: "market",
      symbol,
      name: str(o.name) ?? symbol,
      price_usd: num(o.price_usd),
      change_24h_pct: num(o.change_24h_pct),
      funding_rate_pct: num(o.funding_rate_pct),
    };
  }
  if (o.type === "position") {
    const id = str(o.position_id);
    const market = symbolOf(o.market);
    const side = sideOf(o.side);
    const leverage = num(o.leverage);
    if (!id || !market || !side || leverage === null || leverage <= 0) return null;
    return {
      type: "position",
      position_id: id,
      market,
      side,
      leverage,
      move_since_entry_pct: num(o.move_since_entry_pct),
      liquidation_distance_pct: num(o.liquidation_distance_pct),
    };
  }
  if (o.type === "facts") {
    const market = symbolOf(o.market);
    const title = str(o.title);
    const kind = o.kind === "position" || o.kind === "scenario" || o.kind === "funding" ? o.kind : null;
    if (!market || !title || !kind) return null;
    const rows = Array.isArray(o.rows) ? o.rows.map(parseFactRow).filter((r): r is FactRow => r !== null).slice(0, MAX_ROWS) : [];
    if (rows.length === 0) return null;
    const at = str(o.as_of);
    return {
      type: "facts",
      kind,
      title,
      position_id: str(o.position_id),
      market,
      side: sideOf(o.side),
      rows,
      warning: str(o.warning),
      note: str(o.note),
      as_of: at && Number.isFinite(Date.parse(at)) ? at : null,
    };
  }
  if (o.type === "calc") {
    const c = parseCalc(o);
    return c ? { type: "calc", ...c } : null;
  }
  return null;
}

/**
 * A calculator's answer, or null without a title and at least one row. Cells
 * are kept as text, never cut; a row has as many cells as the widest row
 * (missing ones read as empty), at most four.
 */
export function parseCalc(raw: unknown): CalcResult | null {
  const o = obj(raw);
  const title = o ? str(o.title) : null;
  if (!o || !title) return null;
  const rows: CalcRow[] = [];
  for (const r of Array.isArray(o.rows) ? o.rows : []) {
    const x = obj(r);
    const l = x ? str(x.label) : null;
    if (!x || !l || !Array.isArray(x.cells)) continue;
    const cells = x.cells.slice(0, MAX_CALC_COLS).map((c) => (typeof c === "string" ? c.trim() : typeof c === "number" && Number.isFinite(c) ? String(c) : ""));
    rows.push({ label: l, cells, tone: x.tone === "calm" || x.tone === "notice" || x.tone === "warn" ? x.tone : null, pnl: x.pnl === true });
    if (rows.length === MAX_CALC_ROWS) break;
  }
  if (rows.length === 0) return null;
  const width = Math.max(...rows.map((r) => r.cells.length));
  for (const r of rows) while (r.cells.length < width) r.cells.push("");
  const cols = (Array.isArray(o.columns) ? o.columns : []).map((c) => (typeof c === "string" ? c.trim() : ""));
  const at = str(o.as_of);
  return {
    kind: str(o.kind) ?? "calc",
    title,
    // headers only when they fit the cells: one per cell, or one more for the labels
    columns: cols.length === width || cols.length === width + 1 ? cols : [],
    rows,
    note: str(o.note),
    as_of: at && Number.isFinite(Date.parse(at)) ? at : null,
  };
}

/** One row of a facts card, or null without a label and a value. */
export function parseFactRow(raw: unknown): FactRow | null {
  const o = obj(raw);
  const l = o ? str(o.label) : null;
  const v = o ? str(o.value) : null;
  if (!o || !l || !v) return null;
  return { label: l, value: v, sub: str(o.sub), tone: o.tone === "gain" || o.tone === "loss" || o.tone === "risk" ? o.tone : null, pnl: o.pnl === true };
}

/* ------------------------------------------------------------------ watches (api/watches.ts) */

export type WatchMetric = "funding" | "liq_distance" | "price" | "open_interest_change" | "holding_cost" | "plan_condition";

export type WatchRule = {
  metric: WatchMetric;
  market: string | null;
  position_id: string | null;
  op: "above" | "below";
  value: number;
  window: string | null;
  unit: string;
};

/** What the trader typed and what sine understood, not saved yet. */
export type WatchDraft = { text: string; summary: string; rule: WatchRule };

const METRICS: WatchMetric[] = ["funding", "liq_distance", "price", "open_interest_change", "holding_cost", "plan_condition"];

export function toRule(raw: unknown): WatchRule | null {
  const o = obj(raw);
  if (!o) return null;
  if (!METRICS.includes(o.metric as WatchMetric)) return null;
  if (o.op !== "above" && o.op !== "below") return null;
  if (typeof o.value !== "number" || !Number.isFinite(o.value)) return null;
  return {
    metric: o.metric as WatchMetric,
    market: str(o.market),
    position_id: str(o.position_id),
    op: o.op,
    value: o.value,
    window: str(o.window),
    unit: typeof o.unit === "string" ? o.unit : "",
  };
}

/** A draft watch, or null without the words, a summary and a valid rule. */
export function toDraft(raw: unknown): WatchDraft | null {
  const o = obj(raw);
  if (!o) return null;
  const text = str(o.text);
  const summary = str(o.summary);
  const rule = toRule(o.rule);
  return text && summary && rule ? { text, summary, rule } : null;
}

/** One action, or null when it is malformed or of a type this app does not know. */
export function parseAction(raw: unknown): ChatAction | null {
  const o = obj(raw);
  if (!o) return null;
  // a watch to confirm: the draft under `watch` (or flat on the action); the card has its own words, so no label is needed
  if (o.type === "confirm_watch") {
    const watch = toDraft(o.watch ?? o);
    return watch ? { type: "confirm_watch", label: label(o.label) ?? watch.summary, watch } : null;
  }
  const l = label(o.label);
  if (!l) return null;
  if (o.type === "open_market") {
    const symbol = symbolOf(o.symbol);
    return symbol ? { type: "open_market", label: l, symbol } : null;
  }
  if (o.type === "draft_order") {
    const symbol = symbolOf(o.symbol);
    const side = sideOf(o.side);
    if (!symbol || !side) return null;
    const leverage = num(o.leverage);
    const margin = num(o.margin_usd);
    return {
      type: "draft_order",
      label: l,
      symbol,
      side,
      leverage: leverage !== null && leverage > 0 ? leverage : null,
      margin_usd: margin !== null && margin > 0 ? margin : null,
    };
  }
  if (o.type === "write_plan") {
    const id = str(o.position_id);
    return id ? { type: "write_plan", label: l, position_id: id, draft: toPlanDraft(o.draft) } : null;
  }
  return null;
}

/** A drafted plan: its words, the lines where it would be wrong (as the plan endpoint takes them), how long to hold. Null without words. */
export function toPlanDraft(raw: unknown): PlanDraft | null {
  const o = obj(raw);
  const text = o ? str(o.text) : null;
  if (!o || !text) return null;
  const wrong = (Array.isArray(o.wrong_if) ? o.wrong_if : [])
    .map((w) => {
      const x = obj(w);
      const type = x ? str(x.type) : null;
      const params = x ? obj(x.params) : null;
      return type && params ? { type, params } : null;
    })
    .filter((w): w is PlanDraft["wrong_if"][number] => w !== null);
  const hold = num(o.hold_hours);
  return { text, wrong_if: wrong, hold_hours: hold !== null && hold > 0 ? hold : null };
}

/** The cards of a message: known, well-formed ones only, at most four. */
export const parseCards = (raw: unknown): ChatCard[] =>
  Array.isArray(raw) ? raw.map(parseCard).filter((c): c is ChatCard => c !== null).slice(0, MAX_CARDS) : [];

/** The actions of a message: known, well-formed ones only, at most two. */
export const parseActions = (raw: unknown): ChatAction[] =>
  Array.isArray(raw) ? raw.map(parseAction).filter((a): a is ChatAction => a !== null).slice(0, MAX_ACTIONS) : [];

/** The agent's follow-up questions: trimmed, no repeats, at most three. */
export function parseSuggestions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    const x = str(v);
    if (!x || x.length > MAX_SUGGESTION || out.some((o) => o.toLowerCase() === x.toLowerCase())) continue;
    out.push(x);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

/** A reply's text as paragraphs: split on blank lines, trimmed, empty ones dropped. */
export function paragraphs(text: unknown): string[] {
  if (typeof text !== "string") return [];
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

/** A chat message from the API with `text`, `cards` and `actions` made safe to render. */
export function withContent<M extends object>(m: M): M & { text: string; cards: ChatCard[]; actions: ChatAction[] } {
  const o = (m ?? {}) as Obj;
  return { ...m, text: typeof o.text === "string" ? o.text : "", cards: parseCards(o.cards), actions: parseActions(o.actions) };
}

/**
 * The market a write_plan action is about: from a position card for that
 * position in the same message, else from the trader's open positions.
 */
export function planMarket(a: WritePlanAction, cards: ChatCard[], open: { id: string; market: string }[]): string | null {
  for (const c of cards) if ((c.type === "position" || c.type === "facts") && c.position_id === a.position_id) return c.market;
  return open.find((p) => p.id === a.position_id)?.market ?? null;
}
