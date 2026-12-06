/**
 * What sine remembers about the trader (GET /agent/memory): groups of items,
 * each with its words, where it came from and when. Notes the trader wrote
 * (or asked the chat to remember) can be edited and removed; things derived
 * from records (rules, plans, playbooks) are read-only and say where to change
 * them. POST /agent/memory adds a note; PUT /agent/memory/{id} changes one;
 * DELETE /agent/memory/{id} removes one, and the agent stops using it.
 *
 * Not in schema.d.ts yet: every answer is read defensively here (a bad item
 * is dropped, never the screen). Pure apart from the calls, so the parsers
 * are covered by test/memory.test.mjs.
 */
import { api } from "./client";

export type MemoryItem = { id: string; text: string; source: string; at: string | null; editable: boolean; removable: boolean };
export type MemoryGroup = { key: string; title: string; items: MemoryItem[] };
export type Memory = { as_of: string; groups: MemoryGroup[] };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** One item, or null when it has no id or no words. */
export function toMemoryItem(raw: unknown): MemoryItem | null {
  const o = obj(raw);
  const id = o ? str(o.id) : null;
  const text = o ? str(o.text) : null;
  if (!o || !id || !text) return null;
  const at = str(o.at);
  return { id, text, source: str(o.source) ?? "", at: at && !Number.isNaN(Date.parse(at)) ? at : null, editable: o.editable === true, removable: o.removable === true };
}

/** The whole answer; groups without a usable item are left out. Null when it is not one. */
export function toMemory(raw: unknown): Memory | null {
  const o = obj(raw);
  if (!o || !Array.isArray(o.groups)) return null;
  const groups: MemoryGroup[] = [];
  for (const g of o.groups) {
    const go = obj(g);
    const key = go ? str(go.key) : null;
    const title = go ? str(go.title) : null;
    if (!go || !key || !title) continue;
    const items = (Array.isArray(go.items) ? go.items : []).map(toMemoryItem).filter((i): i is MemoryItem => i !== null);
    if (items.length > 0) groups.push({ key, title, items });
  }
  return { as_of: str(o.as_of) ?? "", groups };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "today", "yesterday", "3 Dec", or "3 Dec 2025" in another year; "" when unknown. */
export function dayText(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}

/** The quiet line under an item: where it came from and when ("From chat · 3 Dec"). */
export const originLine = (i: Pick<MemoryItem, "source" | "at">, now: Date = new Date()): string => [i.source, dayText(i.at, now)].filter(Boolean).join(" · ");

/** A note to send: trimmed, inner runs of spaces kept as typed, at most 500 characters; null when empty. */
export const MAX_NOTE = 500;
export const cleanNote = (text: string): string | null => {
  const t = text.trim();
  return t ? t.slice(0, MAX_NOTE) : null;
};

/** Item with this id replaced (or removed with `next` null). */
export function replaceItem(m: Memory, id: string, next: MemoryItem | null): Memory {
  return {
    ...m,
    groups: m.groups
      .map((g) => ({ ...g, items: g.items.flatMap((i) => (i.id === id ? (next ? [next] : []) : [i])) }))
      .filter((g) => g.items.length > 0),
  };
}

/* ------------------------------------------------------------------ calls */

export const fetchMemory = (): Promise<Memory> =>
  api.memory().then((r) => {
    const m = toMemory(r);
    if (!m) throw new Error("Unexpected response from /agent/memory");
    return m;
  });

export const addNote = (text: string): Promise<MemoryItem | null> => api.addMemory(text).then(toMemoryItem);
export const editNote = (id: string, text: string): Promise<MemoryItem | null> => api.updateMemory(id, text).then(toMemoryItem);
export const removeNote = (id: string) => api.deleteMemory(id);
