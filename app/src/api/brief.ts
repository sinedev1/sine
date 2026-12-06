/**
 * GET /agent/brief: what changed since the trader last opened the app, in
 * short titled lines computed in code on the backend. `show` false means
 * nothing to show (opened recently, or nothing to say). POST
 * /agent/brief/seen stores this visit as the new "last opened".
 *
 * Not in schema.d.ts yet: read defensively, so a malformed answer reads as
 * "nothing to show". Pure apart from the calls (test/brief-notable.test.mjs).
 */
import { api } from "./client";

export type BriefSectionKey = "positions" | "market" | "costs" | "plan" | "watch";
export type BriefSection = { key: BriefSectionKey; title: string; body: string };

export type DailyBriefData = {
  as_of: string;
  since: string | null;
  show: boolean;
  greeting: string;
  account: { value_usd: number | null; change_usd: number | null } | null;
  sections: BriefSection[];
  hidden: boolean;
};

const KEYS: BriefSectionKey[] = ["positions", "market", "costs", "plan", "watch"];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The brief, checked. A brief with nothing to say is never shown. */
export function toBrief(raw: unknown): DailyBriefData | null {
  const o = obj(raw);
  if (!o) return null;
  const sections = (Array.isArray(o.sections) ? o.sections : [])
    .map((v): BriefSection | null => {
      const x = obj(v);
      const title = x ? str(x.title) : null;
      const body = x ? str(x.body) : null;
      if (!x || !title || !body) return null;
      return { key: KEYS.includes(x.key as BriefSectionKey) ? (x.key as BriefSectionKey) : "market", title, body };
    })
    .filter((x): x is BriefSection => x !== null);
  const acct = obj(o.account);
  const greeting = str(o.greeting);
  return {
    as_of: str(o.as_of) ?? "",
    since: str(o.since),
    show: o.show === true && sections.length > 0 && greeting !== null,
    greeting: greeting ?? "",
    account: acct ? { value_usd: num(acct.value_usd), change_usd: num(acct.change_usd) } : null,
    sections,
    hidden: o.hidden === true,
  };
}

/** At most this many sections show at first; the rest behind "Show all" (the open positions stay on the first screen). */
export const BRIEF_SHOWN = 3;

export const briefRows = (sections: BriefSection[], all: boolean): { rows: BriefSection[]; more: number } =>
  all || sections.length <= BRIEF_SHOWN ? { rows: sections, more: 0 } : { rows: sections.slice(0, BRIEF_SHOWN), more: sections.length - BRIEF_SHOWN };

/** Minutes east of UTC (UTC+1 is 60), what `tz_offset_min` carries. */
export const tzOffsetMin = (d = new Date()): number => -d.getTimezoneOffset();

export const fetchBrief = (): Promise<DailyBriefData | null> => api.agentBrief(tzOffsetMin()).then(toBrief);
export const markBriefSeen = () => api.agentBriefSeen();
