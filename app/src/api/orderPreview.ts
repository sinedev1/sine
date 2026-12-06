/**
 * POST /orders/preview: "Understand this trade" on the review stage. Every
 * figure is computed by the backend in code (no model call): the exposure,
 * what a 1%, 2% and 5% move does for and against, the one sentence, the
 * account line and any of the trader's own rules this order crosses.
 *
 * `useOrderPreview` asks once the inputs have been still for a moment
 * (debounced), drops answers for inputs that have since changed, and never
 * reports an error: a missing route or a failure simply means no preview.
 * Nothing waits on it.
 */
import { useEffect, useState } from "react";
import { ApiRequestError } from "./client";
import { authed } from "./overview";

export type PreviewScenario = { move_pct: number; pnl_usd: number; roe_pct: number; beyond_liquidation: boolean };
export type PreviewReminder = { id: string; text: string };

export type OrderPreview = {
  as_of: string;
  notional_usd: number;
  liq_move_pct: number | null;
  scenarios: PreviewScenario[];
  sentence: string;
  account: { exposure_before_usd: number; exposure_after_usd: number; free_collateral_after_usd: number | null; line: string | null } | null;
  reminders: PreviewReminder[];
};

export type PreviewRequest = { market: string; side: "long" | "short"; margin_usd: number; leverage: number };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** The answer, checked: null without a sentence or an exposure. Bad rows and reminders are dropped. */
export function toPreview(raw: unknown): OrderPreview | null {
  const o = obj(raw);
  if (!o) return null;
  const notional = fin(o.notional_usd);
  const sentence = str(o.sentence);
  if (notional === null || !sentence) return null;
  const scenarios = (Array.isArray(o.scenarios) ? o.scenarios : [])
    .map((v): PreviewScenario | null => {
      const r = obj(v);
      const move = fin(r?.move_pct);
      const pnl = fin(r?.pnl_usd);
      const roe = fin(r?.roe_pct);
      return r && move !== null && pnl !== null && roe !== null ? { move_pct: move, pnl_usd: pnl, roe_pct: roe, beyond_liquidation: r.beyond_liquidation === true } : null;
    })
    .filter((x): x is PreviewScenario => x !== null);
  const a = obj(o.account);
  const before = fin(a?.exposure_before_usd);
  const after = fin(a?.exposure_after_usd);
  const account =
    a && before !== null && after !== null ? { exposure_before_usd: before, exposure_after_usd: after, free_collateral_after_usd: fin(a.free_collateral_after_usd), line: str(a.line) } : null;
  const reminders = (Array.isArray(o.reminders) ? o.reminders : [])
    .map((v, i): PreviewReminder | null => {
      const r = obj(v);
      const text = str(r?.text);
      return text ? { id: str(r?.id) ?? `rule-${i}`, text } : null;
    })
    .filter((x): x is PreviewReminder => x !== null);
  return { as_of: str(o.as_of) ?? "", notional_usd: notional, liq_move_pct: fin(o.liq_move_pct), scenarios, sentence, account, reminders };
}

export const fetchOrderPreview = (r: PreviewRequest, signal?: AbortSignal): Promise<OrderPreview> =>
  authed<unknown>("POST", "/orders/preview", r, signal).then((raw) => {
    const p = toPreview(raw);
    if (!p) throw new ApiRequestError({ kind: "parse", message: "Unexpected response from /orders/preview" });
    return p;
  });

export const PREVIEW_DEBOUNCE_MS = 350;

/** The preview for these inputs, or null (not asked yet, still on its way, missing route, any failure). */
export function useOrderPreview(req: PreviewRequest | null): OrderPreview | null {
  const key = req ? `${req.market}|${req.side}|${req.margin_usd}|${req.leverage}` : null;
  const [state, setState] = useState<{ key: string; data: OrderPreview } | null>(null);
  useEffect(() => {
    if (!key || !req) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchOrderPreview(req, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setState({ key, data });
        })
        .catch(() => {});
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // the key holds every input
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state && state.key === key ? state.data : null;
}
