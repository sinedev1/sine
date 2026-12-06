/**
 * GET /markets/notable: markets where something measurably unusual is
 * happening (funding outside its usual range, open interest moving against a
 * flat price, an unusually large day), held markets first, at most six.
 * Chosen by rules in code; never a ranking by expected return. An empty list
 * is a valid answer.
 *
 * Not in schema.d.ts yet: read defensively. Pure apart from the call
 * (test/brief-notable.test.mjs).
 */
import { api } from "./client";

export type NotableTag = "Funding" | "Market structure" | "Volatility" | "Your position";
export type NotableItem = { symbol: string; tag: NotableTag; title: string; body: string; held: boolean };
export type Notable = { as_of: string; items: NotableItem[]; note: string | null };

const TAGS: NotableTag[] = ["Funding", "Market structure", "Volatility", "Your position"];
export const MAX_NOTABLE = 6;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function toNotable(raw: unknown): Notable | null {
  const o = obj(raw);
  if (!o || !Array.isArray(o.items)) return null;
  const items = o.items
    .map((v): NotableItem | null => {
      const x = obj(v);
      if (!x) return null;
      const symbol = str(x.symbol);
      const title = str(x.title);
      const body = str(x.body);
      if (!symbol || !title || !body) return null;
      return { symbol: symbol.toUpperCase(), tag: TAGS.includes(x.tag as NotableTag) ? (x.tag as NotableTag) : "Market structure", title, body, held: x.held === true };
    })
    .filter((x): x is NotableItem => x !== null);
  // held markets first, as the contract says, without reordering the rest
  const ordered = [...items.filter((i) => i.held), ...items.filter((i) => !i.held)].slice(0, MAX_NOTABLE);
  return { as_of: str(o.as_of) ?? "", items: ordered, note: str(o.note) };
}

export const fetchNotable = (): Promise<Notable> =>
  api.notable().then((r) => {
    const n = toNotable(r);
    if (!n) throw new Error("Unexpected response from /markets/notable");
    return n;
  });
