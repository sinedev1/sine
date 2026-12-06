/**
 * Controls for the account screens (You, Wallet, Settings, Recap), built on the
 * shared tokens:
 * - `Group`: a section title (17pt semibold), an optional quiet line, and a card
 *   of rows. Every group has the same spacing above (32) and below the title (8).
 * - `SetRow`: a label and line on the left, the control centred on the right, a
 *   hairline above at the card's inset (none on the first row).
 * - `OptionList`: one choice out of a few as a list, each option with a line
 *   that says what it does. Never wraps into a second row of pills.
 * - `LimitStepper`: minus, value, plus. The value is centred in a fixed width;
 *   minus and plus turn off at their limits, and the whole control can be off.
 * - `FigureLabel`: a label with an "i" that explains it in one tap.
 */
import type { ReactNode } from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import { Icon } from "../brand/Icon";
import { PressableScale } from "../lib/motion";
import { Tip } from "./overlays";
import { ring, T } from "./primitives";
import { Card } from "./surface";
import { color as C, radius, space, TOUCH } from "../theme/tokens";

type St = { hovered?: boolean; focused?: boolean; pressed?: boolean };

/** A section heading: 17pt semibold, an optional quiet line, 32 above and 8 below. */
export function SectionHead({ title, line, first }: { title: string; line?: string; first?: boolean }) {
  return (
    <View style={{ paddingTop: first ? space[5] : space[6], paddingBottom: space[2], gap: 2 }}>
      <T step="section" accessibilityRole="header">
        {title}
      </T>
      {line ? (
        <T step="small" tone={C.inkSoft}>
          {line}
        </T>
      ) : null}
    </View>
  );
}

/** A titled group of rows on one card. */
export function Group({ title, line, children, testID, first }: { title: string; line?: string; children: ReactNode; testID?: string; first?: boolean }) {
  return (
    <View testID={testID}>
      <SectionHead title={title} line={line} first={first} />
      <Card>{children}</Card>
    </View>
  );
}

/** One row of a group: words on the left, the control centred on the right, anything below (an option list, a stepper). */
export function SetRow({ label, line, control, below, first, dim }: { label: string; line?: ReactNode; control?: ReactNode; below?: ReactNode; first?: boolean; dim?: boolean }) {
  return (
    <View style={{ paddingVertical: space[4], borderTopWidth: first ? 0 : 1, borderTopColor: C.sand, gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[4], minHeight: 32 }}>
        <View style={{ flex: 1, gap: 2, opacity: dim ? 0.5 : 1 }}>
          <T step="body" weight="medium">
            {label}
          </T>
          {typeof line === "string" ? (
            <T step="small" tone={C.inkSoft}>
              {line}
            </T>
          ) : (
            line
          )}
        </View>
        {control}
      </View>
      {below}
    </View>
  );
}

export type ListOption<V extends string> = { value: V; label: string; line?: string };

/** One choice out of a few, as a list: a ring that fills when chosen, the name and what it does. */
export function OptionList<V extends string>({ options, value, onChange, label, disabled }: { options: ListOption<V>[]; value: V | null; onChange: (v: V) => void; label: string; disabled?: boolean }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <PressableScale
            key={o.value}
            haptic="selection"
            scaleTo={0.99}
            disabled={disabled}
            onPress={() => !on && onChange(o.value)}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityHint={o.line}
            accessibilityState={{ checked: on, disabled: !!disabled }}
            style={(st) => [
              {
                minHeight: TOUCH + 8,
                flexDirection: "row",
                alignItems: "center",
                gap: space[3],
                paddingVertical: space[3],
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: C.sand,
                opacity: disabled ? 0.5 : 1,
              } as ViewStyle,
              ring((st as St).focused),
            ]}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <T step="body" weight={on ? "semibold" : "medium"}>
                {o.label}
              </T>
              {o.line ? (
                <T step="small" tone={C.inkSoft}>
                  {o.line}
                </T>
              ) : null}
            </View>
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: radius.round,
                borderWidth: on ? 0 : 1.5,
                borderColor: C.stone,
                backgroundColor: on ? C.ink : "transparent",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {on ? <Icon name="check" size={14} color={C.paper} /> : null}
            </View>
          </PressableScale>
        );
      })}
    </View>
  );
}

function StepButton({ icon, label, onPress, off }: { icon: "minus" | "plus"; label: string; onPress: () => void; off: boolean }) {
  return (
    <Pressable
      onPress={off ? undefined : onPress}
      disabled={off}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off }}
      style={(st) => [
        { width: 40, height: 40, borderRadius: radius.round, alignItems: "center", justifyContent: "center", backgroundColor: !off && ((st as St).hovered || st.pressed) ? C.stone : "transparent" },
        ring((st as St).focused),
      ]}
    >
      <Icon name={icon} size={18} color={off ? C.stone : C.ink} />
    </Pressable>
  );
}

/** Minus, value, plus for a threshold. The value sits centred in a fixed width whatever its digits. */
export function LimitStepper({
  value,
  onChange,
  step,
  min,
  max,
  format,
  label,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  step: number;
  min: number;
  max: number;
  format: (v: number) => string;
  label: string;
  disabled?: boolean;
}) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));
  const atMin = disabled || value <= min;
  const atMax = disabled || value >= max;
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: format(value) }}
      accessibilityState={{ disabled: !!disabled }}
      accessibilityActions={disabled ? [] : [{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => {
        const next = clamp(value + (e.nativeEvent.actionName === "increment" ? step : -step));
        if (next !== value) onChange(next);
      }}
      style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.round, backgroundColor: C.sand, paddingHorizontal: 2, opacity: disabled ? 0.5 : 1 }}
    >
      <StepButton icon="minus" label={`${label}: less`} off={atMin} onPress={() => onChange(clamp(value - step))} />
      <T step="small" weight="medium" figures numberOfLines={1} style={{ width: 52, textAlign: "center" }}>
        {format(value)}
      </T>
      <StepButton icon="plus" label={`${label}: more`} off={atMax} onPress={() => onChange(clamp(value + step))} />
    </View>
  );
}

/** An empty or unavailable list: a glyph in a sand circle, one line that says why, one that says what will appear. */
export function EmptyNote({ icon, title, line, testID }: { icon: "history" | "info" | "wallet"; title: string; line?: string; testID?: string }) {
  return (
    <Card testID={testID}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[4] }}>
        <View style={{ width: 40, height: 40, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
          <Icon name={icon} size={20} color={C.inkSoft} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body" weight="medium">
            {title}
          </T>
          {line ? (
            <T step="small" tone={C.inkSoft}>
              {line}
            </T>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

/** A figure's label with an "i" beside it; a tap explains the figure in one plain line. */
export function FigureLabel({ label, tip, tone = C.inkSoft }: { label: string; tip: string; tone?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], flexShrink: 1 }}>
      <T step="small" tone={tone} style={{ flexShrink: 1 }}>
        {label}
      </T>
      <Tip label={label} text={tip} />
    </View>
  );
}
