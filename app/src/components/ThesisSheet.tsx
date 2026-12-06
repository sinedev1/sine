/**
 * Thesis at entry, in two short steps so each one has a single job:
 *   1. why, and for how long
 *   2. what would prove it wrong (suggested from the user's words)
 * Optional and skippable. Shown after an order confirms (carrying what was
 * typed on the order screen, so nothing is typed twice), and from a position's
 * "Your plan" link to view and edit. Step 2 calls POST
 * /positions/:id/thesis/draft once to suggest conditions (nothing is saved
 * until "Save the plan"), then PUT /positions/:id/thesis. A target price saved
 * earlier is kept; it is no longer asked for here.
 */
import { memo, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../api/client";
import type { InvalidationInput, InvalidationType, Position, Thesis } from "../api/types";
import { invalidationLabel } from "../api/cards";
import { Icon } from "../brand/Icon";
import { parseAmount } from "../lib/format";
import { priceDecimals, waveName } from "../lib/markets";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";
import { Choice, TextField } from "./controls";
import { Sheet } from "./overlays";
import { Button, LinkButton, ring, T } from "./primitives";

type Cond = { key: string; mine?: boolean; type: InvalidationType; params: Record<string, unknown>; on: boolean; why?: string; status?: "active" | "hit" | "cleared" };

const HORIZONS = [
  { value: 1, label: "thesis.h1d" },
  { value: 7, label: "thesis.h1w" },
  { value: 30, label: "thesis.h1m" },
  { value: 90, label: "thesis.h3m" },
  { value: 0, label: "thesis.hNone" },
] as const;

let seq = 0;
const key = () => `c${++seq}`;

export type PlanTarget = Pick<Position, "id" | "market" | "side" | "entry_price">;

/** "I'm wrong if…" as picked on the order screen, before the position exists. */
export type WrongIf = "move5" | "move10" | "week" | "none";
/** What the trader wrote on the order screen, carried into the plan after the fill. */
export type PrePlan = { why: string; wrong: WrongIf | null };

/** The quick choice as a condition on the filled position (a price line from the real entry, or a week). */
function prePlanConds(wrong: WrongIf | null, target: PlanTarget): Cond[] {
  const long = target.side === "long";
  if (wrong === "move5" || wrong === "move10") {
    const pct = wrong === "move5" ? 0.05 : 0.1;
    const raw = target.entry_price * (long ? 1 - pct : 1 + pct);
    const price = Number(raw.toFixed(priceDecimals(raw)));
    return [{ key: key(), type: "price_level", params: { price, direction: long ? "below" : "above" }, on: true, mine: true }];
  }
  if (wrong === "week") return [{ key: key(), type: "time_elapsed", params: { hours: 168 }, on: true }];
  return [];
}

/** A drafted plan as the chat carries it (api/chatContent PlanDraft). */
export type PlanDraftInput = { text: string; wrong_if: { type: string; params: Record<string, unknown> }[]; hold_hours: number | null };

export const ThesisSheet = memo(function ThesisSheet({
  target,
  mode,
  prefill,
  draft,
  onClose,
  onSaved,
}: {
  target: PlanTarget | null;
  mode: "new" | "edit";
  /** new plans only: what was typed on the order screen */
  prefill?: PrePlan | null;
  /**
   * A plan drafted in the chat from the trader's words: the sheet opens with it
   * filled in (words, lines, how long), nothing saved until "Save the plan".
   * Replaces a saved plan's words and lines; a saved target price is kept.
   */
  draft?: PlanDraftInput | null;
  onClose: () => void;
  onSaved?: (t: Thesis) => void;
}) {
  const [step, setStep] = useState<"why" | "wrong">("why");
  const [loading, setLoading] = useState(false);
  const [reasoning, setReasoning] = useState("");
  const [days, setDays] = useState<number | null>(null);
  const [targetPrice, setTargetPrice] = useState<number | null>(null);
  const [conds, setConds] = useState<Cond[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const targetId = target?.id ?? null;
  // read once when the sheet opens (the caller keeps it until the sheet closes)
  const [carried] = useState(() =>
    draft && target
      ? {
          why: draft.text.trim(),
          conds: draft.wrong_if.map((w) => ({ key: key(), type: w.type as InvalidationType, params: w.params, on: true, mine: w.type === "price_level" })),
          days: draft.hold_hours ? Math.max(1, Math.round(draft.hold_hours / 24)) : null,
          drafted: true,
        }
      : mode === "new" && prefill && target
        ? { why: prefill.why.trim(), conds: prePlanConds(prefill.wrong, target), days: null, drafted: false }
        : null,
  );
  // load the saved plan when editing
  useEffect(() => {
    setStep("why");
    setReasoning(carried?.why ?? "");
    setDays(carried?.days ?? null);
    setTargetPrice(null);
    setConds(carried?.conds ?? []);
    setSuggested(false);
    setNote(null);
    setError(null);
    if (!targetId || mode !== "edit") return;
    setLoading(true);
    api
      .thesis(targetId)
      .then(({ thesis }) => {
        if (!thesis) return;
        setTargetPrice(thesis.target ?? null);
        // a drafted plan keeps its own words and lines
        if (carried) return;
        setReasoning(thesis.reasoning);
        setDays(thesis.horizon?.days ? Math.round(thesis.horizon.days) : 0);
        setTargetPrice(thesis.target ?? null);
        setConds(thesis.invalidations.map((i) => ({ key: key(), type: i.type, params: i.params, on: true, status: i.status })));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    // keyed on the id: callers pass a fresh target object on every render
  }, [targetId, mode, carried]);

  if (!target) return null;
  const market = target.market;
  const long = target.side === "long";

  const suggest = async () => {
    if (!reasoning.trim()) {
      setError(s("thesis.needWords"));
      return;
    }
    setDrafting(true);
    setSuggested(true);
    setError(null);
    try {
      const d = await api.draftThesis(target.id, reasoning.trim());
      if (days === null && d.draft.horizon?.days) setDays(Math.round(d.draft.horizon.days));
      if (targetPrice === null && d.draft.target) setTargetPrice(d.draft.target);
      setConds((cs) => {
        const have = new Set(cs.map((c) => `${c.type}:${JSON.stringify(c.params)}`));
        const add = d.draft.invalidations
          .filter((i) => !have.has(`${i.type}:${JSON.stringify(i.params)}`))
          .map((i) => ({ key: key(), type: i.type, params: i.params, on: i.origin === "from_text", why: i.why }));
        return [...cs, ...add];
      });
      setNote(d.draft.invalidations.length ? null : s("thesis.noConds"));
    } catch (e) {
      setError(tradeMessage(e));
    } finally {
      setDrafting(false);
    }
  };

  const addPriceLine = () => {
    const raw = target.entry_price * (long ? 0.95 : 1.05);
    const price = Number(raw.toFixed(priceDecimals(raw)));
    setConds((cs) => [...cs, { key: key(), type: "price_level", params: { price, direction: long ? "below" : "above" }, on: true, mine: true }]);
  };

  const next = () => {
    if (!reasoning.trim()) {
      setError(s("thesis.needWords"));
      return;
    }
    setError(null);
    setStep("wrong");
    // suggest once from the words; a choice carried from the order screen does not stop it
    if (conds.length === 0 || (carried && !carried.drafted && !suggested)) void suggest();
  };

  const save = async () => {
    if (!reasoning.trim()) {
      setError(s("thesis.needWords"));
      return;
    }
    const invalidations = conds
      .filter((c) => c.on)
      .map((c) => ({ type: c.type, params: c.params }) as InvalidationInput)
      .filter((c) => c.type !== "price_level" || Number(c.params.price) > 0);
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveThesis(target.id, {
        reasoning: reasoning.trim(),
        horizon: days ? { days } : null,
        target: targetPrice && targetPrice > 0 ? targetPrice : null,
        invalidations,
      });
      onSaved?.(saved as unknown as Thesis);
      onClose();
    } catch (e) {
      setError(tradeMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const why = step === "why";
  return (
    <Sheet
      visible
      testID="thesis-sheet"
      title={!why ? s("thesis.wrongTitle") : mode === "new" ? s("thesis.title") : s("thesis.editTitle", { market: waveName(market) })}
      onClose={onClose}
      footer={
        <View style={{ gap: space[2] }}>
          {error && (
            <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
              {error}
            </T>
          )}
          {why ? (
            <Button big tone="hero" label={s("thesis.next")} onPress={next} />
          ) : (
            <Button big tone="hero" label={saving ? s("thesis.saving") : s("thesis.save")} disabled={saving || drafting} onPress={() => !saving && !drafting && save()} />
          )}
          <View style={{ flexDirection: "row", justifyContent: "center" }}>
            {why ? (
              <LinkButton label={mode === "new" ? s("thesis.skip") : s("btn.cancel")} onPress={onClose} />
            ) : (
              <LinkButton label={s("thesis.back")} onPress={() => setStep("why")} />
            )}
          </View>
        </View>
      }
    >
      {why ? (
        <View style={{ gap: space[4], paddingBottom: space[2] }}>
          <TextField
            multiline
            value={reasoning}
            onChangeText={(v) => {
              setReasoning(v.slice(0, 4000));
              setError(null);
            }}
            placeholder={loading ? s("thesis.loading") : s(long ? "thesis.whyPlaceholderLong" : "thesis.whyPlaceholderShort", { market })}
            accessibilityLabel={s("thesis.why")}
          />
          <Choice label={s("thesis.horizon")} value={days} onChange={setDays} options={HORIZONS.map((h) => ({ value: h.value, label: s(h.label) }))} />
          <T step="small" tone={C.inkSoft}>
            {s("thesis.short")}
          </T>
        </View>
      ) : (
        <View style={{ paddingBottom: space[2] }}>
          <T step="small" tone={C.inkSoft} style={{ paddingBottom: space[3] }}>
            {drafting ? s("thesis.drafting") : (note ?? s("thesis.wrongHint"))}
          </T>
          {conds.map((c) => (
            <CondRow
              key={c.key}
              c={c}
              market={market}
              onToggle={() => setConds((cs) => cs.map((x) => (x.key === c.key ? { ...x, on: !x.on } : x)))}
              onPrice={(price) => setConds((cs) => cs.map((x) => (x.key === c.key ? { ...x, params: { ...x.params, price } } : x)))}
            />
          ))}
          {!drafting && (
            <View style={{ marginTop: space[3] }}>
              <LinkButton label={s("thesis.addPrice")} onPress={addPriceLine} />
            </View>
          )}
        </View>
      )}
    </Sheet>
  );
});

function CondRow({ c, market, onToggle, onPrice }: { c: Cond; market: string; onToggle: () => void; onPrice: (p: number) => void }) {
  const [text, setText] = useState(c.type === "price_level" ? String(c.params.price ?? "") : "");
  const status = c.status === "hit" ? s("thesis.statusHit") : c.type === "custom_text" ? s("thesis.notChecked") : null;
  return (
    <View style={{ paddingVertical: space[3], borderTopWidth: 1, borderTopColor: C.stone, gap: space[2] }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: c.on }}
        accessibilityLabel={invalidationLabel(c, market)}
        style={(st) => [{ flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 44 }, ring((st as { focused?: boolean }).focused)]}
      >
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: radius.sm,
            borderWidth: 1,
            borderColor: C.ink,
            backgroundColor: c.on ? C.ink : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {c.on && <Icon name="check" size={16} color={C.paper} />}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body" figures>
            {invalidationLabel(c, market)}
          </T>
          {status && (
            <T step="small" weight="medium" tone={c.status === "hit" ? C.trough : C.inkSoft}>
              {status}
            </T>
          )}
        </View>
      </Pressable>
      {c.type === "price_level" && c.on && c.mine && (
        <View style={{ paddingLeft: 36 }}>
          <TextField
            prefix="$"
            value={text}
            onChangeText={(v) => {
              const clean = v.replace(/[^0-9.]/g, "");
              setText(clean);
              const n = parseAmount(clean);
              if (Number.isFinite(n) && n > 0) onPrice(n);
            }}
            inputMode="decimal"
            keyboardType="decimal-pad"
            accessibilityLabel={s("thesis.priceLine")}
          />
        </View>
      )}
    </View>
  );
}
