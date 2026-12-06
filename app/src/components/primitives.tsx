/**
 * Text, pills, buttons, icon buttons, the Practice badge and the text link.
 * Values from components.css: round radius, hairline borders, sine eases.
 * Primary buttons carry depth (5 Dec 2026): a gentle top-to-bottom gradient
 * from the palette and a soft shadow in their own colour that sinks as they
 * are pressed.
 * Touch targets are at least 44pt (hitSlop where the drawn control is smaller).
 */
import { forwardRef, type ComponentRef, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Icon, type IconName } from "../brand/Icon";
import { PressableScale, type HapticKind } from "../lib/motion";
import { color as C, gradient as G, icon as ICON, num, radius, space, text, tinted, TOUCH, type GradientSpec, type TypeStep } from "../theme/tokens";
import { GradientFill } from "./surface";

type State = PressableStateCallbackType & { hovered?: boolean; focused?: boolean };

/** The web focus ring: 3px indigo, offset 3px. Native shows the OS focus. */
export const ring = (focused?: boolean, offset = 3): ViewStyle =>
  Platform.OS === "web" && focused
    ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: offset } as ViewStyle)
    : {};

export function T({
  step = "body",
  weight,
  tone,
  figures,
  style,
  ...rest
}: TextProps & {
  step?: TypeStep;
  weight?: "regular" | "medium" | "semibold" | "bold";
  tone?: string;
  /** tabular numerals */
  figures?: boolean;
  style?: StyleProp<TextStyle>;
}) {
  return <Text {...rest} style={[text(step, { weight }), tone ? { color: tone } : null, figures ? num : null, style]} />;
}

const HIT = (h: number) => {
  const pad = Math.max(0, Math.ceil((TOUCH - h) / 2));
  return { top: pad, bottom: pad, left: 0, right: 0 };
};

/** plain: ink outline. quiet: bare. small: sand. light: a shell pill for the pastel hero. */
export type PillVariant = "plain" | "quiet" | "small" | "light";

export function Pill({
  label,
  variant = "plain",
  selected,
  icon,
  onPress,
  accessibilityLabel,
  style,
}: {
  label: string;
  variant?: PillVariant;
  selected?: boolean;
  icon?: IconName;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const h = variant === "small" ? 36 : 40;
  return (
    <PressableScale
      haptic="selection"
      onPress={onPress}
      hitSlop={HIT(h)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={selected !== undefined ? { selected } : undefined}
      style={(s: State) => {
        const hover = s.hovered || s.pressed;
        let bg: string = "transparent";
        let border: string = variant === "plain" ? C.ink : "transparent";
        if (variant === "small") bg = hover ? C.stone : C.sand;
        else if (variant === "light") bg = hover ? C.sand : C.shell;
        else if (hover) bg = C.sand;
        if (selected) {
          bg = C.ink;
          border = C.ink;
        }
        return [
          {
            minHeight: h,
            paddingHorizontal: variant === "small" ? space[3] : space[4],
            borderRadius: radius.round,
            borderWidth: 1,
            borderColor: border,
            backgroundColor: bg,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: space[2],
          } as ViewStyle,
          ring(s.focused),
          style,
        ];
      }}
    >
      {(s: State) => {
        const fg = selected ? C.paper : variant === "quiet" && !(s.hovered || s.pressed) ? C.inkSoft : C.ink;
        return (
          <>
            {icon && <Icon name={icon} size={16} color={fg} />}
            <T step="small" weight="medium" tone={fg} numberOfLines={1}>
              {label}
            </T>
          </>
        );
      }}
    </PressableScale>
  );
}

export type ButtonTone = "hero" | "crest" | "trough" | "quiet";

const FILL: Record<ButtonTone, string> = { hero: C.hero, crest: C.crest, trough: C.trough, quiet: "transparent" };
const SHEEN: Record<Exclude<ButtonTone, "quiet">, GradientSpec> = { hero: G.buttonHero, crest: G.buttonCrest, trough: G.buttonTrough };

export const Button = forwardRef<ComponentRef<typeof View>, {
  label: string;
  tone?: ButtonTone;
  big?: boolean;
  /** stays pressable so pressing can explain why it will not work */
  disabled?: boolean;
  icon?: IconName;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  /** the tick on press; big buttons default to a firmer one */
  haptic?: HapticKind;
}>(function Button({ label, tone = "hero", big, disabled, icon, onPress, accessibilityLabel, accessibilityHint, style, haptic }, ref) {
  const solid = tone !== "quiet" && !disabled;
  return (
    <PressableScale
      ref={ref}
      haptic={disabled ? "warning" : (haptic ?? (big ? "medium" : "light"))}
      onPress={onPress}
      lift={solid ? tinted(FILL[tone], "button") : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      style={(s: State) => {
        let bg = FILL[tone];
        // a disabled outline button stays an outline, so it never reads as a grey slab beside the one real action
        if (disabled) bg = tone === "quiet" ? "transparent" : C.stone;
        else if (tone === "hero" && s.pressed) bg = C.heroDeep;
        else if (tone === "quiet" && (s.hovered || s.pressed)) bg = C.sand;
        else if (tone !== "quiet" && s.hovered) bg = C.ink;
        return [
          {
            minHeight: big ? 64 : 48,
            paddingHorizontal: space[5],
            borderRadius: radius.round,
            backgroundColor: bg,
            borderWidth: tone === "quiet" ? 1 : 0,
            borderColor: disabled ? C.stone : C.ink,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: space[3],
            alignSelf: big ? "stretch" : "flex-start",
          } as ViewStyle,
          ring(s.focused),
          style,
        ];
      }}
    >
      {(st: State) => {
        const fg = disabled ? C.inkSoft : tone === "quiet" ? C.ink : C.paper;
        return (
          <>
            {/* the sheen: the fill lifted a few percent at the top; gone while pressed or hovered, so the press reads as the fill deepening */}
            {solid && !st.pressed && !st.hovered && <GradientFill spec={SHEEN[tone as Exclude<ButtonTone, "quiet">]} radius={radius.round} />}
            {/* in a View: on the web a bare svg would paint under the absolutely placed sheen and leave an empty slot that pushes the label right */}
            {icon && (
              <View>
                <Icon name={icon} size={big ? 24 : 20} color={fg} />
              </View>
            )}
            <T step={big ? (label.length > 16 ? "bodyL" : "subtitle") : "body"} weight="medium" tone={fg} numberOfLines={1}>
              {label}
            </T>
          </>
        );
      }}
    </PressableScale>
  );
});

export function IconButton({
  icon,
  label,
  size = 40,
  iconSize = 24,
  color = C.ink,
  hoverFill = C.sand,
  onPress,
  expanded,
  haptic,
}: {
  icon: IconName;
  /** what the button does, read by screen readers */
  label: string;
  size?: number;
  iconSize?: number;
  color?: string;
  hoverFill?: string;
  onPress?: () => void;
  expanded?: boolean;
  /** a tick when it changes something (a stepper); none for back, close and links */
  haptic?: HapticKind;
}) {
  return (
    <PressableScale
      haptic={haptic}
      scaleTo={0.92}
      onPress={onPress}
      hitSlop={Math.max(0, Math.ceil((TOUCH - size) / 2))}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded !== undefined ? { expanded } : undefined}
      style={(s: State) => [
        {
          width: size,
          height: size,
          borderRadius: radius.round,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: s.hovered || s.pressed ? hoverFill : "transparent",
        } as ViewStyle,
        ring(s.focused),
      ]}
    >
      <Icon name={icon} size={iconSize} color={color} />
    </PressableScale>
  );
}

/** Saffron pill: marks sample or not-yet-real things. */
export function Badge({ label }: { label: string }) {
  return (
    <View
      style={{
        height: 26,
        paddingHorizontal: space[3],
        borderRadius: radius.round,
        backgroundColor: C.saffron,
        justifyContent: "center",
      }}
    >
      <T step="label" weight="semibold">
        {label}
      </T>
    </View>
  );
}

/** A quiet sand tag beside a name, like "Practice only". */
export function QuietTag({ label }: { label: string }) {
  return (
    <View style={{ height: 22, paddingHorizontal: space[2], borderRadius: radius.round, backgroundColor: C.sand, justifyContent: "center" }}>
      <T step="label" tone={C.inkSoft} numberOfLines={1}>
        {label}
      </T>
    </View>
  );
}

/**
 * Real funds: a light outline pill with a small teal status dot, so it never
 * reads as the saffron Practice badge and never competes with the figure
 * beside it. Its centre lines up with an adjacent label.
 */
export function LiveBadge({ label, onDark }: { label: string; /** paper outline and words, for the indigo hero */ onDark?: boolean }) {
  return (
    <View
      style={{
        height: 24,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: space[2],
        paddingRight: 10,
        borderRadius: radius.round,
        borderWidth: 1,
        borderColor: onDark ? "rgba(242, 236, 225, 0.5)" : "rgba(29, 27, 42, 0.16)",
        backgroundColor: onDark ? "transparent" : "rgba(250, 247, 241, 0.55)",
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: onDark ? C.paper : C.crest }} />
      <T step="label" weight="medium" tone={onDark ? C.paper : C.ink}>
        {label}
      </T>
    </View>
  );
}

/** The trailing chevron that marks a row or card as opening something: one size, one stroke, one quiet tone everywhere. */
export function Chevron({ tone = C.inkSoft, size = ICON.chevron }: { tone?: string; size?: number }) {
  return (
    <View accessible={false} importantForAccessibility="no" style={{ width: size, alignItems: "center" }}>
      <Icon name="chevron-right" size={size} color={tone} strokeWidth={ICON.stroke} />
    </View>
  );
}

/** Underlined text link. Hover turns indigo. */
export function LinkButton({
  label,
  onPress,
  accessibilityRole = "button",
}: {
  label: string;
  onPress?: () => void;
  accessibilityRole?: "button" | "link";
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={{ top: 12, bottom: 12, left: 4, right: 4 }}
      accessibilityRole={accessibilityRole}
      style={(s: State) => [{ paddingVertical: space[1], alignSelf: "flex-start" }, ring(s.focused)]}
    >
      {(s: State) => (
        <T
          step="small"
          weight="medium"
          tone={s.hovered ? C.hero : C.ink}
          style={{ textDecorationLine: "underline", textDecorationColor: s.hovered ? C.hero : C.ink }}
        >
          {label}
        </T>
      )}
    </Pressable>
  );
}

/** A hairline rule. */
export function Rule({ tone = C.ink, style }: { tone?: string; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ height: 1, backgroundColor: tone }, style]} />;
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: "row", alignItems: "center" }, style]}>{children}</View>;
}

export { num };
