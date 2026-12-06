/**
 * Playbooks: a named setup the trader takes again and again, written once.
 * When they take it, what proves it wrong, how long they expect to hold it,
 * a leverage ceiling.
 *
 *   GET /playbooks, POST /playbooks, PUT /playbooks/:id, DELETE /playbooks/:id
 *   POST /positions/:id/playbook   { playbook_id }   tag (and plan) a position
 *   GET /playbooks/results          trades, net, win rate per playbook
 *
 * The backend computes every figure; this file reads the answers defensively
 * (`toPlaybooks`, `toResults`: a bad row is dropped, never the screen) and
 * turns the editor's few choices into the body the backend takes
 * (`draftFrom`, `draftInput`). A failed or missing route reads as "no
 * playbooks": the order screen then shows its plan step as before.
 *
 * Pure apart from the store at the bottom; the pure part is covered by
 * test/playbooks.test.mjs.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./client";
import { t } from "../strings";

/* ------------------------------------------------------------------ types */

/** What proves the setup wrong: relative to the entry (a move against, time since opening) or the trader's own words. */
export type WrongIf =
  | { type: "move_against"; params: { pct: number } }
  | { type: "time_elapsed"; params: { hours: number } }
  | { type: "custom_text"; params: { text: string } }
  /** any other condition the backend knows; kept as it came, shown in plain words where possible */
  | { type: "other"; raw: { type: string; params: Record<string, unknown> } };

export type Playbook = {
  id: string;
  name: string;
  entry: string;
  wrong_if: WrongIf[];
  hold_hours: number | null;
  max_leverage: number | null;
  created_at: string;
  archived: boolean;
};

export type PlaybookInput = {
  name: string;
  entry: string;
  wrong_if: { type: string; params: Record<string, unknown> }[];
  hold_hours: number | null;
  max_leverage: number | null;
};

export type ResultRow = {
  /** null: "Own plan" or "No plan" */
  playbook_id: string | null;
  name: string;
  trades: number;
  wins: number | null;
  /** null under 5 trades with a known result */
  win_rate_pct: number | null;
  net_usd: number | null;
  avg_hold_hours: number | null;
  /** some result in the row is an estimate */
  estimated: boolean;
};

export type PlaybookResults = { as_of: string; period_days: number | null; rows: ResultRow[]; note: string };

export const NAME_MAX = 40;
export const ENTRY_MAX = 300;

/* ------------------------------------------------------------------ reading */

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pos = (v: unknown): number | null => {
  const x = fin(v);
  return x !== null && x > 0 ? x : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

function toWrongIf(v: unknown): WrongIf | null {
  const o = obj(v);
  const type = str(o?.type);
  const params = obj(o?.params) ?? {};
  if (!o || !type) return null;
  if (type === "move_against") {
    const pct = pos(params.pct) ?? pos(params.move_pct);
    return pct !== null ? { type, params: { pct } } : null;
  }
  if (type === "time_elapsed") {
    const hours = pos(params.hours);
    return hours !== null ? { type, params: { hours } } : null;
  }
  if (type === "custom_text") {
    const text = str(params.text);
    return text ? { type, params: { text } } : null;
  }
  return { type: "other", raw: { type, params } };
}

function toPlaybook(v: unknown): Playbook | null {
  const o = obj(v);
  const id = str(o?.id);
  const name = str(o?.name);
  if (!o || !id || !name) return null;
  return {
    id,
    name,
    entry: str(o.entry) ?? "",
    wrong_if: (Array.isArray(o.wrong_if) ? o.wrong_if : []).map(toWrongIf).filter((w): w is WrongIf => w !== null),
    hold_hours: pos(o.hold_hours),
    max_leverage: pos(o.max_leverage),
    created_at: str(o.created_at) ?? "",
    archived: o.archived === true,
  };
}

/** GET /playbooks, checked: the playbooks still in use, oldest first as the backend sends them. */
export function toPlaybooks(raw: unknown): Playbook[] {
  const list = obj(raw)?.playbooks;
  return (Array.isArray(list) ? list : []).map(toPlaybook).filter((p): p is Playbook => p !== null && !p.archived);
}

/** GET /playbooks/results, checked; null when there is nothing readable. */
export function toResults(raw: unknown): PlaybookResults | null {
  const o = obj(raw);
  if (!o || !Array.isArray(o.rows)) return null;
  const rows = o.rows
    .map((v): ResultRow | null => {
      const r = obj(v);
      const name = str(r?.name);
      const trades = fin(r?.trades);
      if (!r || !name || trades === null || trades < 0) return null;
      return {
        playbook_id: str(r.playbook_id),
        name,
        trades: Math.round(trades),
        wins: fin(r.wins),
        win_rate_pct: fin(r.win_rate_pct),
        net_usd: fin(r.net_usd),
        avg_hold_hours: pos(r.avg_hold_hours),
        estimated: r.estimated === true,
      };
    })
    .filter((x): x is ResultRow => x !== null);
  return { as_of: str(o.as_of) ?? "", period_days: pos(o.period_days), rows, note: str(o.note) ?? t("pb.note") };
}

/* ------------------------------------------------------------------ words */

/** "3 hours", "2 days", "1 week": whole units, the largest that fits exactly, else days rounded. */
export function durationText(hours: number): string {
  const h = Math.max(0, hours);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (h < 24) return plural(Math.max(1, Math.round(h)), t("pb.hour"), t("pb.hours"));
  if (h % 168 === 0) return plural(h / 168, t("pb.week"), t("pb.weeks"));
  if (h % 24 === 0 || h > 72) return plural(Math.round(h / 24), t("pb.day"), t("pb.days"));
  return plural(Math.round(h), t("pb.hour"), t("pb.hours"));
}

/** One condition in plain words: "It moves 5% against me", "2 days pass", the trader's own words. */
export function wrongText(w: WrongIf): string {
  switch (w.type) {
    case "move_against":
      return t("pb.wrongMove", { pct: pctWords(w.params.pct) });
    case "time_elapsed": {
      const time = durationText(w.params.hours);
      return t(/^1 /.test(time) ? "pb.wrongTime1" : "pb.wrongTime", { time });
    }
    case "custom_text":
      return w.params.text;
    default:
      return t("pb.wrongOther");
  }
}

const pctWords = (p: number) => `${Math.round(p * 10) / 10}%`;

/** "12 trades" and the win rate when the backend gives one, else "Not enough trades yet". */
export function resultWords(r: Pick<ResultRow, "trades" | "win_rate_pct">): { trades: string; rate: string } {
  const trades = r.trades === 1 ? t("pb.trade1") : t("pb.trades", { n: r.trades });
  const rate = r.win_rate_pct !== null ? t("pb.winRate", { pct: Math.round(r.win_rate_pct) }) : t("pb.notEnough");
  return { trades, rate };
}

/* ------------------------------------------------------------------ the editor's draft */

export type WrongKind = "move" | "time" | "own";
export type TimeUnit = "hours" | "days";

export type Draft = {
  name: string;
  entry: string;
  wrongKind: WrongKind;
  movePct: number;
  timeN: number;
  timeUnit: TimeUnit;
  ownText: string;
  holdHours: number | null;
  maxLeverage: number | null;
  /** conditions beyond the first, kept untouched when the editor saves */
  rest: WrongIf[];
};

export const DEFAULT_DRAFT: Draft = { name: "", entry: "", wrongKind: "move", movePct: 5, timeN: 2, timeUnit: "days", ownText: "", holdHours: null, maxLeverage: null, rest: [] };

/** The editor's starting point for a playbook (or a new one). */
export function draftFrom(p: Playbook | null): Draft {
  if (!p) return { ...DEFAULT_DRAFT };
  const [first, ...rest] = p.wrong_if;
  const d: Draft = { ...DEFAULT_DRAFT, name: p.name, entry: p.entry, holdHours: p.hold_hours, maxLeverage: p.max_leverage, rest };
  if (first?.type === "move_against") return { ...d, wrongKind: "move", movePct: first.params.pct };
  if (first?.type === "time_elapsed") {
    const h = first.params.hours;
    return h % 24 === 0 ? { ...d, wrongKind: "time", timeN: h / 24, timeUnit: "days" } : { ...d, wrongKind: "time", timeN: h, timeUnit: "hours" };
  }
  if (first?.type === "custom_text") return { ...d, wrongKind: "own", ownText: first.params.text };
  // an unknown first condition stays as it was
  return first ? { ...d, rest: p.wrong_if } : d;
}

const rawOf = (w: WrongIf): { type: string; params: Record<string, unknown> } => (w.type === "other" ? w.raw : { type: w.type, params: { ...w.params } });

/** The body for POST/PUT /playbooks, or null while a required part is missing (a name, when you take it, own words when chosen). */
export function draftInput(d: Draft): PlaybookInput | null {
  const name = d.name.trim().slice(0, NAME_MAX);
  const entry = d.entry.trim().slice(0, ENTRY_MAX);
  if (!name || !entry) return null;
  let first: WrongIf | null;
  if (d.wrongKind === "move") first = d.movePct > 0 ? { type: "move_against", params: { pct: d.movePct } } : null;
  else if (d.wrongKind === "time") first = d.timeN > 0 ? { type: "time_elapsed", params: { hours: d.timeUnit === "days" ? d.timeN * 24 : d.timeN } } : null;
  else first = d.ownText.trim() ? { type: "custom_text", params: { text: d.ownText.trim().slice(0, 500) } } : null;
  if (!first) return null;
  return { name, entry, wrong_if: [first, ...d.rest].map(rawOf), hold_hours: d.holdHours, max_leverage: d.maxLeverage };
}

/* ------------------------------------------------------------------ the shared store */

type State = { key: string | null; list: Playbook[] | null; failed: boolean; version: number };
let state: State = { key: null, list: null, failed: false, version: 0 };
const subs = new Set<() => void>();
const emit = (next: State) => {
  state = next;
  subs.forEach((f) => f());
};
let loading: { key: string; p: Promise<void> } | null = null;

/** Load (again) the trader's playbooks; a failure reads as none, marked failed. */
export function reloadPlaybooks(key: string): Promise<void> {
  if (loading && loading.key === key) return loading.p;
  const p = api
    .playbooks()
    .then((raw) => {
      if (state.key === key || state.key === null) emit({ key, list: toPlaybooks(raw), failed: false, version: state.version + 1 });
    })
    .catch(() => {
      if (state.key === key || state.key === null) emit({ key, list: state.list ?? [], failed: true, version: state.version + 1 });
    })
    .finally(() => {
      if (loading?.p === p) loading = null;
    });
  loading = { key, p };
  return p;
}

/**
 * The trader's playbooks, shared by the order screen and the Playbooks
 * screen. `key` names the account (null when signed out). list: null while
 * the first answer is on its way; [] when there are none or the route failed.
 */
export function usePlaybooks(key: string | null): { list: Playbook[] | null; failed: boolean; version: number } {
  const s = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
    () => state,
  );
  useEffect(() => {
    if (!key) return;
    if (state.key !== key) emit({ key, list: null, failed: false, version: state.version + 1 });
    void reloadPlaybooks(key);
  }, [key]);
  if (!key || s.key !== key) return { list: key ? null : [], failed: false, version: s.version };
  return { list: s.list, failed: s.failed, version: s.version };
}

/** Save a new playbook or changes to one, then reload the list. Throws the API's error. */
export async function savePlaybook(key: string, input: PlaybookInput, id?: string): Promise<void> {
  if (id) await api.updatePlaybook(id, input);
  else await api.createPlaybook(input);
  await reloadPlaybooks(key);
}

/** Archive (or delete, when no trade uses it), then reload. */
export async function archivePlaybook(key: string, id: string): Promise<void> {
  await api.archivePlaybook(id);
  await reloadPlaybooks(key);
}

/** Tag a position with a playbook; with no plan yet the backend also saves one from it. */
export const tagPosition = (positionId: string, playbookId: string | null) => api.tagPlaybook(positionId, playbookId);

/** GET /playbooks/results; null while loading or when the route failed (the screen then shows no figures). */
export function usePlaybookResults(key: string | null, reveal: boolean, version: number): PlaybookResults | null {
  const [res, setRes] = useState<{ k: string; data: PlaybookResults | null } | null>(null);
  const k = key ? `${key}|${reveal}|${version}` : null;
  useEffect(() => {
    if (!k) return;
    let alive = true;
    api
      .playbookResults(reveal)
      .then((raw) => alive && setRes({ k, data: toResults(raw) }))
      .catch(() => alive && setRes({ k, data: null }));
    return () => {
      alive = false;
    };
    // k holds key, reveal and version
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k]);
  // keep the last answer while a refresh is on its way, so the figures do not blink
  return res && key && res.k.startsWith(`${key}|`) ? res.data : null;
}
