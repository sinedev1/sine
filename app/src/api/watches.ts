/**
 * Watches: plain-language monitoring the trader asks for ("Tell me if SOL
 * funding gets unusually high"). The backend turns the words into a rule
 * (POST /watches/draft, never saves), the trader confirms what was
 * understood, and only then POST /watches saves it. GET /watches lists them;
 * PUT pauses or resumes one; DELETE removes it.
 *
 * Not in schema.d.ts yet: every answer is read defensively here, so a
 * half-right answer never breaks a screen. Pure apart from the calls, so the
 * parsers are covered by test/watches.test.mjs.
 */
import { api } from "./client";
import { toDraft, type WatchDraft } from "./chatContent";

// the rule and the draft are read in chatContent.ts (a chat reply can carry a draft too)
export { toDraft, toRule, type WatchDraft, type WatchMetric, type WatchRule } from "./chatContent";

export type Watch = WatchDraft & { id: string; paused: boolean; created_at: string; last_fired_at: string | null };

export type DraftAnswer = { understood: boolean; watch: WatchDraft | null; note: string | null };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function toWatch(raw: unknown): Watch | null {
  const o = obj(raw);
  const d = toDraft(raw);
  const id = o ? str(o.id) : null;
  if (!o || !d || !id) return null;
  return { ...d, id, paused: o.paused === true, created_at: str(o.created_at) ?? "", last_fired_at: str(o.last_fired_at) };
}

/** GET /watches may answer a list or { watches: [...] }. */
export function toWatches(raw: unknown): Watch[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(obj(raw)?.watches) ? (obj(raw)!.watches as unknown[]) : [];
  return list.map(toWatch).filter((w): w is Watch => w !== null);
}

/** Understood only with a usable draft; the note is kept either way. */
export function toDraftAnswer(raw: unknown): DraftAnswer | null {
  const o = obj(raw);
  if (!o) return null;
  const watch = toDraft(o.watch);
  return { understood: o.understood === true && watch !== null, watch, note: str(o.note) };
}

/**
 * Does this message ask to be told about something? Then it goes to the
 * draft first. Only the opening words count, so a question that merely
 * mentions watching goes to the chat as before.
 */
const ASKS = [
  /^(please\s+)?(can you\s+|could you\s+)?(tell|let|alert|notify|ping|warn)\s+me\s+(if|when|whenever|once|as soon as)\b/i,
  /^(please\s+)?(can you\s+|could you\s+)?let\s+me\s+know\s+(if|when|whenever|once|as soon as)\b/i,
  /^(please\s+)?(can you\s+|could you\s+)?(watch|keep an eye|keep watch)\s+(for|on|out for)\b/i,
];
export const looksLikeWatch = (text: string): boolean => ASKS.some((r) => r.test(text.trim()));

/* ------------------------------------------------------------------ calls */

export const fetchWatches = (): Promise<Watch[]> => api.watches().then(toWatches);

export const draftWatch = (text: string): Promise<DraftAnswer> =>
  api.watchDraft(text).then((r) => {
    const a = toDraftAnswer(r);
    if (!a) throw new Error("Unexpected response from /watches/draft");
    return a;
  });

export const saveWatch = (d: WatchDraft): Promise<Watch | null> => api.createWatch({ text: d.text, rule: d.rule, summary: d.summary }).then(toWatch);
export const pauseWatch = (id: string, paused: boolean) => api.updateWatch(id, { paused });
export const deleteWatch = (id: string) => api.deleteWatch(id);

/**
 * The overview's "watching" rows that are not one of the trader's own
 * watches (those are listed first, with their own controls): matched by id
 * (also as a suffix, "watch:<id>") or by the same summary.
 */
export function othersWatched<W extends { id: string; title: string }>(watching: W[], own: Pick<Watch, "id" | "summary">[]): W[] {
  const ids = new Set(own.map((w) => w.id));
  const titles = new Set(own.map((w) => w.summary.trim().toLowerCase()));
  return watching.filter((w) => !ids.has(w.id) && ![...ids].some((id) => w.id.endsWith(`:${id}`)) && !titles.has(w.title.trim().toLowerCase()));
}
