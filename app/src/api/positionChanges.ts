/**
 * What changed in a position since the trader last looked at it, and where
 * its plan's conditions stand: GET /positions/:id/changes when the position's
 * market screen opens, POST /positions/:id/seen when it leaves (that answer
 * becomes the next baseline).
 *
 * The backend computes every figure and formats it; this file only reads the
 * answer defensively (`toChanges`), so a field missing or of the wrong type
 * drops that row instead of breaking the screen. Pure functions here are
 * covered by test/position-changes.test.mjs.
 *
 * The two calls are looked up on `api` by name (positionChanges,
 * positionSeen) until client.ts carries them; while either is missing, or the
 * endpoint answers 404, nothing shows and nothing is sent.
 */
import { api } from "./client";

export type ChangeDirection = "better" | "worse" | "flat";

export type ChangeRow = {
  key: string;
  label: string;
  before: string;
  after: string;
  direction: ChangeDirection;
  /** a P&L figure: hidden while the trader hides P&L */
  pnl: boolean;
};

export type PlanConditionStatus = "met" | "not_met" | "mixed" | "pending" | "manual";

export type PlanCondition = { label: string; status: PlanConditionStatus; detail: string };

export type PositionChanges = {
  as_of: string;
  /** when the trader last looked; null on a first look */
  since: string | null;
  changed: boolean;
  rows: ChangeRow[];
  summary: string;
  plan: PlanCondition[];
};

const DIRECTIONS: ChangeDirection[] = ["better", "worse", "flat"];
const STATUSES: PlanConditionStatus[] = ["met", "not_met", "mixed", "pending", "manual"];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The answer, read defensively; null when it is not a changes answer at all. */
export function toChanges(raw: unknown): PositionChanges | null {
  const r = obj(raw);
  if (!r || typeof r.changed !== "boolean") return null;
  const rows: ChangeRow[] = [];
  for (const x of Array.isArray(r.rows) ? r.rows : []) {
    const o = obj(x);
    const label = str(o?.label);
    const before = str(o?.before);
    const after = str(o?.after);
    if (!o || !label || !before || !after) continue;
    const direction = DIRECTIONS.includes(o.direction as ChangeDirection) ? (o.direction as ChangeDirection) : "flat";
    rows.push({ key: str(o.key) ?? label, label, before, after, direction, pnl: o.pnl === true || o.key === "pnl" });
  }
  const plan: PlanCondition[] = [];
  for (const x of Array.isArray(r.plan) ? r.plan : []) {
    const o = obj(x);
    const label = str(o?.label);
    if (!o || !label) continue;
    const status = STATUSES.includes(o.status as PlanConditionStatus) ? (o.status as PlanConditionStatus) : "manual";
    plan.push({ label, status, detail: str(o.detail) ?? "" });
  }
  const since = str(r.since);
  return {
    as_of: str(r.as_of) ?? "",
    since: since && Number.isFinite(Date.parse(since)) ? since : null,
    changed: r.changed,
    rows,
    summary: str(r.summary) ?? "",
    plan,
  };
}

/**
 * How long ago, in words: "just now", "1 minute ago", "3 hours ago",
 * "2 days ago". Empty for a bad time.
 */
export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const sec = Math.max(0, (now - t) / 1000);
  if (sec < 60) return "just now";
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"} ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return unit(min, "minute");
  const h = Math.floor(min / 60);
  if (h < 24) return unit(h, "hour");
  const d = Math.floor(h / 24);
  if (d < 14) return unit(d, "day");
  return unit(Math.floor(d / 7), "week");
}

type Calls = {
  positionChanges?: (id: string) => Promise<unknown>;
  positionSeen?: (id: string) => Promise<unknown>;
};
const calls = api as unknown as Calls;

/** GET /positions/:id/changes; null when the call is not there yet or the answer is not readable. */
export async function fetchChanges(id: string): Promise<PositionChanges | null> {
  if (typeof calls.positionChanges !== "function") return null;
  return toChanges(await calls.positionChanges(id));
}

/** POST /positions/:id/seen; failures are ignored (the next look compares with the older baseline). */
export function markSeen(id: string): void {
  if (typeof calls.positionSeen !== "function") return;
  calls.positionSeen(id).catch(() => {});
}
