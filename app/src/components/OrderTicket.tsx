/**
 * The order ticket on a sand panel: side toggle, amplitude, margin, the facts
 * grid with a local estimate of where the position closes on its own, the plain
 * liquidation sentence and the submit button. Renders from props alone.
 */
import { useState } from "react";
import { Platform, Pressable, TextInput, View, type ViewStyle } from "react-native";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, font, num, radius, space, text } from "../theme/tokens";
import { cleanAmount, money, parseAmount, priceText, sizeText } from "../lib/format";
import { waveName } from "../lib/markets";
import { maxMargin, quote, type Side } from "../lib/trading";
import { AmplitudeSlider } from "./AmplitudeSlider";
import { Tip } from "./overlays";
import { Button, Pill, ring, T } from "./primitives";

export type TicketValues = { side: Side; amplitude: number; margin: string };

export type OrderTicketProps = TicketValues & {
  symbol: string;
  /** price now: the entry if you ride now */
  price: number;
  balance: number;
  firstView: boolean;
  /** show the error line even before a margin is typed (after a press) */
  showError?: boolean;
  onChange: (v: Partial<TicketValues>) => void;
  onSubmit: () => void;
};

/** Crest and trough, side by side. Selecting recolours the amplitude, slider and button. */
export function SideToggle({ side, onChange, firstView }: { side: Side; onChange: (s: Side) => void; firstView: boolean }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={s("pos.side")} style={{ flexDirection: "row", gap: space[2] }}>
      {(["crest", "trough"] as const).map((x) => {
        const on = side === x;
        const tone = x === "crest" ? C.crest : C.trough;
        const word = x === "crest" ? s("ticket.sideLong") : s("ticket.sideShort");
        // first view pairs the sine word with the usual one: "Crest (long)"
        const usual = x === "crest" ? "long" : "short";
        const label = firstView ? s(x === "crest" ? "app.sideLongFirst" : "app.sideShortFirst") : word;
        return (
          <Pressable
            key={x}
            onPress={() => onChange(x)}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked: on }}
            style={(st) => {
              const hovered = (st as { hovered?: boolean }).hovered;
              return [
                {
                  flex: 1,
                  minHeight: 56,
                  borderRadius: radius.round,
                  borderWidth: 1,
                  borderColor: on ? tone : hovered ? C.ink : C.stone,
                  backgroundColor: on ? (x === "crest" ? C.crestSoft : C.troughSoft) : "transparent",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: space[2],
                  paddingHorizontal: space[2],
                } as ViewStyle,
                ring((st as { focused?: boolean }).focused),
              ];
            }}
          >
            {(st) => {
              const fg = on ? tone : (st as { hovered?: boolean }).hovered ? C.ink : C.inkSoft;
              return (
                <>
                  <Icon name={x} size={22} color={fg} />
                  <T step="bodyL" weight="medium" tone={fg} numberOfLines={1} style={{ flexShrink: 1 }}>
                    {word}
                    {firstView && (
                      <T step="small" weight="medium" tone={fg}>
                        {` (${usual})`}
                      </T>
                    )}
                  </T>
                </>
              );
            }}
          </Pressable>
        );
      })}
    </View>
  );
}

function LabelRow({ label, tip, right }: { label: string; tip?: { label: string; text: string }; right?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: space[3], marginBottom: space[2] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], flexShrink: 1 }}>
        <T step="body" weight="medium">
          {label}
        </T>
        {tip && <Tip label={tip.label} text={tip.text} />}
      </View>
      {right}
    </View>
  );
}

/** Margin input well: "$", the amount, and Max. */
export function MarginWell({ value, onChange, onMax, invalid }: { value: string; onChange: (v: string) => void; onMax: () => void; invalid?: boolean }) {
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        {
          minHeight: 56,
          flexDirection: "row",
          alignItems: "center",
          gap: space[2],
          paddingVertical: space[2],
          paddingRight: space[2],
          paddingLeft: space[4],
          borderRadius: radius.md,
          backgroundColor: C.shell,
        },
        Platform.OS === "web" && focused ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: 2 } as object) : null,
      ]}
    >
      <T step="subtitle" weight="regular" tone={C.inkSoft} accessible={false}>
        $
      </T>
      <TextInput
        value={value}
        onChangeText={(v) => onChange(cleanAmount(v))}
        placeholder="0.00"
        placeholderTextColor={C.stone}
        inputMode="decimal"
        keyboardType="decimal-pad"
        autoComplete="off"
        autoCorrect={false}
        accessibilityLabel={s("ticket.margin")}
        accessibilityHint={s("ticket.marginHint")}
        aria-invalid={invalid}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          text("subtitle"),
          num,
          { flex: 1, minWidth: 0, paddingVertical: 0, fontFamily: font.medium },
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
        ]}
      />
      <Pill variant="small" label={s("btn.max")} accessibilityLabel="Use the most margin available" onPress={onMax} />
    </View>
  );
}

/** Two columns divided by stone hairlines. */
export function FactsGrid({ facts }: { facts: { label: string; value: string; tip?: { label: string; text: string } }[] }) {
  const rows: (typeof facts)[] = [];
  for (let i = 0; i < facts.length; i += 2) rows.push(facts.slice(i, i + 2));
  return (
    <View style={{ marginTop: space[5], borderTopWidth: 1, borderTopColor: C.stone }}>
      {rows.map((r, i) => (
        <View key={i} style={{ flexDirection: "row", borderTopWidth: i === 0 ? 0 : 1, borderTopColor: C.stone }}>
          {r.map((f, j) => (
            <View
              key={f.label}
              accessible
              accessibilityLabel={`${f.label}: ${f.value}`}
              style={{
                flex: 1,
                paddingVertical: space[3],
                gap: 2,
                paddingLeft: j === 1 ? space[4] : 0,
                borderLeftWidth: j === 1 ? 1 : 0,
                borderLeftColor: C.stone,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
                <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
                  {f.label}
                </T>
                {f.tip && <Tip label={f.tip.label} text={f.tip.text} />}
              </View>
              <T step="body" weight="medium" figures numberOfLines={1}>
                {f.value}
              </T>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

export function OrderTicket(p: OrderTicketProps) {
  const margin = parseAmount(p.margin);
  const q = quote({ side: p.side, amplitude: p.amplitude, margin, price: p.price, balance: p.balance });
  const crest = p.side === "crest";
  const tone = crest ? C.crest : C.trough;
  const hasNumbers = Number.isFinite(margin) && margin > 0;
  const error = hasNumbers || p.showError ? q.error : null;
  const liqLine = hasNumbers
    ? s(crest ? "ticket.liquidationPlainLong" : "ticket.liquidationPlainShort", { market: p.symbol, price: priceText(p.symbol, q.liquidation) })
    : null;

  return (
    <View
      style={{
        paddingTop: space[5],
        paddingHorizontal: space[4],
        paddingBottom: space[5],
        borderRadius: radius.lg,
        backgroundColor: C.sand,
      }}
    >
      <T step="subtitle" accessibilityRole="header" style={{ marginBottom: space[4] }}>
        {s("ticket.title", { market: waveName(p.symbol) })}
      </T>

      <SideToggle side={p.side} firstView={p.firstView} onChange={(side) => p.onChange({ side })} />
      <T step="small" tone={C.inkSoft} style={{ marginTop: space[2] }}>
        {crest ? s("ticket.sideLongHint") : s("ticket.sideShortHint")}
      </T>

      <View style={{ marginTop: space[5] }}>
        <LabelRow
          label={p.firstView ? s("app.amplitudeFirst") : s("ticket.amplitude")}
          tip={{ label: s("ticket.amplitude"), text: s("tip.amplitude") }}
          right={
            <T step="title" figures tone={tone} style={{ lineHeight: 36 }} accessible={false}>
              {p.amplitude}×
            </T>
          }
        />
        <AmplitudeSlider value={p.amplitude} side={p.side} onChange={(amplitude) => p.onChange({ amplitude })} />
        <T step="small" tone={C.inkSoft} style={{ marginTop: space[2] }}>
          {s("ticket.amplitudeHint", { x: p.amplitude })}
        </T>
      </View>

      <View style={{ marginTop: space[5] }}>
        <LabelRow
          label={s("ticket.margin")}
          tip={{ label: s("ticket.margin"), text: s("tip.margin") }}
          right={
            <T step="small" tone={C.inkSoft} figures>
              {s("ticket.available")} {money(p.balance)}
            </T>
          }
        />
        <MarginWell
          value={p.margin}
          invalid={error === "err.noFunds" || error === "err.sizeZero"}
          onChange={(margin) => p.onChange({ margin })}
          onMax={() => p.onChange({ margin: maxMargin(p.balance, p.amplitude).toFixed(2) })}
        />
      </View>

      <FactsGrid
        facts={[
          { label: s("ticket.size"), value: `${sizeText(p.symbol, hasNumbers ? q.size : 0)} ${p.symbol}` },
          { label: s("ticket.entry"), value: priceText(p.symbol, p.price) },
          { label: s("ticket.fee"), value: money(hasNumbers ? q.fee : 0) },
          {
            label: p.firstView ? s("app.liquidationFirst") : s("ticket.liquidation"),
            value: hasNumbers ? priceText(p.symbol, q.liquidation) : s("extra.notSet"),
            tip: { label: s("ticket.liquidation"), text: s("app.tipLiquidationEstimate") },
          },
        ]}
      />

      <View style={{ paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.stone }}>
        <View style={{ minHeight: 41, marginBottom: space[3] }} accessibilityLiveRegion="polite">
          {error ? (
            <T step="small" weight="medium" tone={C.trough}>
              {s(error)}
            </T>
          ) : liqLine ? (
            <T step="small" figures>
              {liqLine}
            </T>
          ) : null}
        </View>
        <Button
          big
          tone={p.side}
          icon={p.side}
          disabled={!!q.error}
          label={crest ? s("btn.openLong") : s("btn.openShort")}
          accessibilityHint={q.error ? s(q.error) : undefined}
          onPress={p.onSubmit}
        />
        <T step="label" weight="regular" tone={C.inkSoft} style={{ marginTop: space[3], letterSpacing: 0.24 }}>
          {s("app.estimate")}
        </T>
      </View>
    </View>
  );
}
