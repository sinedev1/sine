/**
 * Thesis at entry: why, for how long, and what would prove it wrong. Optional
 * and skippable. Shown after an order confirms, and from a position's
 * "Your plan" link to view and edit. Uses POST /positions/:id/thesis/draft to
 * turn the user's words into suggested conditions (nothing is saved until
 * "Save the plan"), then PUT /positions/:id/thesis.
 */
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../api/client";
import type { InvalidationInput, InvalidationType, Position, Thesis } from "../api/types";
import { invalidationLabel } from "../api/cards";
import { Icon } from "../brand/Icon";
import { parseAmount, priceText } from "../lib/format";
import { waveName } from "../lib/markets";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";
import { Choice, TextField } from "./controls";
import { Sheet } from "./overlays";
import { Button, LinkButton, ring, T } from "./primitives";

type Cond = { key: string; type: InvalidationType; params: Record<string, unknown>; on: boolean; why?: string; status?: "active" | "hit" | "cleared" };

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

export function ThesisSheet({ target, mode, onClose, onSaved }: { target: PlanTarget | null; mode: "new" | "edit"; onClose: () => void; onSaved?: (t: Thesis) => void }) {
  const [loading, setLoading] = useState(false);
  const [reasoning, setReasoning] = useState("");
  const [days, setDays] = useState<number | null>(null);
  const [targetPrice, setTargetPrice] = useState("");
  const [conds, setConds] = useState<Cond[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // load the saved plan when editing
  useEffect(() => {
    setReasoning("");
    setDays(null);
    setTargetPrice("");
    setConds([]);
    setNote(null);
    setError(null);
    if (!target || mode !== "edit") return;
    setLoading(true);
    api
      .thesis(target.id)
      .then(({ thesis }) => {
        if (!thesis) return;
        setReasoning(thesis.reasoning);
        setDays(thesis.horizon?.days ? Math.round(thesis.horizon.days) : 0);
        setTargetPrice(thesis.target ? String(thesis.target) : "");
        setConds(thesis.invalidations.map((i) => ({ key: key(), type: i.type, params: i.params, on: true, status: i.status })));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [target, mode]);

  if (!target) return null;
  const market = target.market;
  const long = target.side === "long";

  const suggest = async () => {
    if (!reasoning.trim()) {
      setError(s("thesis.needWords"));
      return;
    }
    setDrafting(true);
    setError(null);
    try {
      const d = await api.draftThesis(target.id, reasoning.trim());
      if (days === null && d.draft.horizon?.days) setDays(Math.round(d.draft.horizon.days));
      if (!targetPrice && d.draft.target) setTargetPrice(String(d.draft.target));
      setConds((cs) => {
        const have = new Set(cs.map((c) => `${c.type}:${JSON.stringify(c.params)}`));
        const add = d.draft.invalidations
          .filter((i) => !have.has(`${i.type}:${JSON.stringify(i.params)}`))
          .map((i) => ({ key: key(), type: i.type, params: i.params, on: i.origin === "from_text", why: i.why }));
        return [...cs, ...add];
      });
      setNote(d.notes[0] ?? s("thesis.drafted"));
    } catch (e) {
      setError(tradeMessage(e));
    } finally {
      setDrafting(false);
    }
  };

  const addPriceLine = () => {
    const price = Math.round(target.entry_price * (long ? 0.95 : 1.05) * 100) / 100;
    setConds((cs) => [...cs, { key: key(), type: "price_level", params: { price, direction: long ? "below" : "above" }, on: true }]);
  };

  const save = async () => {
    if (!reasoning.trim()) {
      setError(s("thesis.needWords"));
      return;
    }
    const tgt = parseAmount(targetPrice);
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
        target: Number.isFinite(tgt) && tgt > 0 ? tgt : null,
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

  return (
    <Sheet
      visible
      testID="thesis-sheet"
      title={mode === "new" ? s("thesis.title") : s("thesis.editTitle", { market: waveName(market) })}
      onClose={onClose}
      footer={
        <View style={{ gap: space[3] }}>
          {error && (
            <T step="small" weight="medium" tone={C.trough} accessibilityLiveRegion="polite">
              {error}
            </T>
          )}
          <View style={{ flexDirection: "row", gap: space[3], justifyContent: "flex-end", flexWrap: "wrap" }}>
            <Button tone="quiet" label={mode === "new" ? s("thesis.skip") : s("btn.cancel")} onPress={onClose} />
            <Button tone="hero" label={saving ? s("thesis.saving") : s("thesis.save")} disabled={saving} onPress={() => !saving && save()} />
          </View>
        </View>
      }
    >
      <View style={{ gap: space[5] }}>
        <T step="body" tone={C.inkSoft}>
          {mode === "new" ? s("thesis.intro") : s("thesis.editIntro")}
        </T>
        {loading && (
          <T step="small" tone={C.inkSoft}>
            {s("thesis.loading")}
          </T>
        )}

        <View style={{ gap: space[2] }}>
          <T step="body" weight="medium">
            {s("thesis.why")}
          </T>
          <TextField
            multiline
            value={reasoning}
            onChangeText={(v) => {
              setReasoning(v.slice(0, 4000));
              setError(null);
            }}
            placeholder={s(long ? "thesis.whyPlaceholderLong" : "thesis.whyPlaceholderShort", { market })}
            accessibilityLabel={s("thesis.why")}
          />
        </View>

        <View style={{ gap: space[2] }}>
          <T step="body" weight="medium">
            {s("thesis.horizon")}
          </T>
          <Choice label={s("thesis.horizon")} value={days} onChange={setDays} options={HORIZONS.map((h) => ({ value: h.value, label: s(h.label) }))} />
        </View>

        <View style={{ gap: space[2] }}>
          <T step="body" weight="medium">
            {s("thesis.wrong")}
          </T>
          <T step="small" tone={C.inkSoft}>
            {s("thesis.wrongHint")}
          </T>
          <View style={{ marginTop: space[2] }}>
            {conds.map((c) => (
              <CondRow
                key={c.key}
                c={c}
                market={market}
                onToggle={() => setConds((cs) => cs.map((x) => (x.key === c.key ? { ...x, on: !x.on } : x)))}
                onPrice={(price) => setConds((cs) => cs.map((x) => (x.key === c.key ? { ...x, params: { ...x.params, price } } : x)))}
              />
            ))}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[5], marginTop: space[2] }}>
            <LinkButton label={drafting ? s("thesis.drafting") : s("thesis.suggest")} onPress={() => !drafting && suggest()} />
            <LinkButton label={s("thesis.addPrice")} onPress={addPriceLine} />
          </View>
          {note && (
            <T step="small" tone={C.inkSoft}>
              {note}
            </T>
          )}
        </View>

        <View style={{ gap: space[2] }}>
          <T step="body" weight="medium">
            {s("thesis.target")}
          </T>
          <TextField
            prefix="$"
            value={targetPrice}
            onChangeText={(v) => setTargetPrice(v.replace(/[^0-9.]/g, ""))}
            inputMode="decimal"
            keyboardType="decimal-pad"
            placeholder={priceText(market, target.entry_price).slice(1)}
            accessibilityLabel={s("thesis.target")}
          />
        </View>
      </View>
    </Sheet>
  );
}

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
          {c.why && (
            <T step="small" tone={C.inkSoft}>
              {c.why}
            </T>
          )}
          {status && (
            <T step="small" weight="medium" tone={c.status === "hit" ? C.trough : C.inkSoft}>
              {status}
            </T>
          )}
        </View>
      </Pressable>
      {c.type === "price_level" && c.on && (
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
