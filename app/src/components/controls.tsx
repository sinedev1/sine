/**
 * Controls for the account screens: switch, choice row, text field, hidden
 * value, section header, setting row and the sub-page scaffold. Built from the
 * same tokens as the ticket: flat fills, hairlines, round radius, 44pt targets.
 * Also the screen scaffolds: the pushed page, the tab page and the list row.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, RefreshControl, ScrollView, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t as s } from "../strings";
import { color as C, duration, font, num, radius, space, text } from "../theme/tokens";
import { useSession } from "../session/SessionProvider";
import { haptic, PressableScale } from "../lib/motion";
import { IconButton, ring, T } from "./primitives";

type St = { hovered?: boolean; focused?: boolean; pressed?: boolean };

/** On and off. A 52 by 32 track: ink when on, stone when off, paper knob. */
export function Toggle({ value, onChange, label, hint, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  const on = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    on.value = withTiming(value ? 1 : 0, { duration: duration.quick });
  }, [value, on]);
  // the knob slides 20pt (52 track, 3 padding, 26 knob)
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: on.value * 20 }] }));
  return (
    <Pressable
      onPress={() => {
        if (disabled) return;
        haptic.light();
        onChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      hitSlop={6}
      style={(st) => [{ width: 52, height: 32, borderRadius: radius.round, padding: 3, backgroundColor: disabled ? C.sand : value ? C.ink : C.stone, justifyContent: "center" }, ring((st as St).focused)]}
    >
      <Animated.View style={[{ width: 26, height: 26, borderRadius: radius.round, backgroundColor: C.paper }, knob]} />
    </Pressable>
  );
}

/** A row of pills where one is chosen (radio group). */
export function Choice<V extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: V; label: string }[];
  value: V | null;
  onChange: (v: V) => void;
  label: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <PressableScale
            key={String(o.value)}
            haptic="selection"
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on }}
            hitSlop={{ top: 2, bottom: 2 }}
            style={(st) => [
              {
                minHeight: 40,
                paddingHorizontal: space[4],
                borderRadius: radius.round,
                borderWidth: 1,
                borderColor: on ? C.ink : (st as St).hovered ? C.ink : C.stone,
                backgroundColor: on ? C.ink : (st as St).hovered ? C.sand : "transparent",
                alignItems: "center",
                justifyContent: "center",
              } as ViewStyle,
              ring((st as St).focused),
            ]}
          >
            <T step="small" weight="medium" tone={on ? C.paper : C.ink}>
              {o.label}
            </T>
          </PressableScale>
        );
      })}
    </View>
  );
}

/** A text well on shell, like the margin well. */
export function TextField({ multiline, style, prefix, ...rest }: TextInputProps & { prefix?: string }) {
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        {
          minHeight: multiline ? 112 : 52,
          flexDirection: "row",
          alignItems: multiline ? "flex-start" : "center",
          gap: space[2],
          paddingVertical: space[3],
          paddingHorizontal: space[4],
          borderRadius: radius.md,
          backgroundColor: C.shell,
        },
        Platform.OS === "web" && focused ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: 2 } as object) : null,
      ]}
    >
      {prefix && (
        <T step="bodyL" tone={C.inkSoft} accessible={false}>
          {prefix}
        </T>
      )}
      <TextInput
        {...rest}
        multiline={multiline}
        placeholderTextColor={C.inkSoft}
        onFocus={(e) => {
          setFocused(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          rest.onBlur?.(e);
        }}
        style={[
          text("bodyL"),
          num,
          { flex: 1, minWidth: 0, paddingVertical: 0, fontFamily: font.regular, textAlignVertical: multiline ? "top" : "center" },
          multiline ? { minHeight: 88 } : null,
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
          style,
        ]}
      />
    </View>
  );
}

/** The calm hidden state for a number, with a one-tap reveal. */
export function HiddenValue({ step = "body", compact }: { step?: "body" | "small" | "subtitle"; compact?: boolean }) {
  const { setRevealed } = useSession();
  return (
    <Pressable
      onPress={() => setRevealed(true)}
      accessibilityRole="button"
      accessibilityLabel={s("hide.hiddenLabel")}
      accessibilityHint={s("hide.revealHint")}
      hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: space[2] }, ring((st as St).focused)]}
    >
      <View style={{ flexDirection: "row", gap: 3 }} accessible={false}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={{ width: step === "subtitle" ? 9 : 6, height: step === "subtitle" ? 9 : 6, borderRadius: 9, backgroundColor: C.stone }} />
        ))}
      </View>
      {!compact && (
        <T step={step === "subtitle" ? "small" : "label"} weight="medium" tone={C.inkSoft} style={{ textDecorationLine: "underline" }}>
          {s("hide.show")}
        </T>
      )}
    </Pressable>
  );
}

export function SectionTitle({ title, line }: { title: string; line?: string }) {
  return (
    <View style={{ paddingTop: space[6], paddingBottom: space[3], gap: space[1] }}>
      <T step="subtitle" accessibilityRole="header">
        {title}
      </T>
      {line && (
        <T step="small" tone={C.inkSoft}>
          {line}
        </T>
      )}
    </View>
  );
}

/** Label and sentence on the left, control on the right, stone hairline above. */
export function SettingRow({ label, line, control, below }: { label: string; line?: string; control?: ReactNode; below?: ReactNode }) {
  return (
    <View style={{ paddingVertical: space[4], borderTopWidth: 1, borderTopColor: C.stone, gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[4] }}>
        <View style={{ flex: 1, gap: 2 }}>
          <T step="body" weight="medium">
            {label}
          </T>
          {line && (
            <T step="small" tone={C.inkSoft}>
              {line}
            </T>
          )}
        </View>
        {control}
      </View>
      {below}
    </View>
  );
}

/** A minus, value, plus stepper for a threshold. */
export function Stepper({ value, onChange, step, min, max, format, label }: { value: number; onChange: (v: number) => void; step: number; min: number; max: number; format: (v: number) => string; label: string }) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: format(value) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onChange(clamp(value + (e.nativeEvent.actionName === "increment" ? step : -step)))}
      style={{ flexDirection: "row", alignItems: "center", gap: space[1], borderRadius: radius.round, backgroundColor: C.sand, paddingHorizontal: space[1] }}
    >
      <IconButton icon="minus" iconSize={18} size={36} label={`${label}: less`} onPress={() => onChange(clamp(value - step))} hoverFill={C.stone} />
      <T step="small" weight="medium" figures style={{ minWidth: 48, textAlign: "center" }}>
        {format(value)}
      </T>
      <IconButton icon="plus" iconSize={18} size={36} label={`${label}: more`} onPress={() => onChange(clamp(value + step))} hoverFill={C.stone} />
    </View>
  );
}

/** The bar at the top of a pushed screen: a back arrow, the title, an optional control on the right. */
export function ScreenHeader({ title, right, onBack, backIcon = "arrow-left", backLabel = s("page.back") }: { title?: ReactNode; right?: ReactNode; onBack?: () => void; backIcon?: "arrow-left" | "close"; backLabel?: string }) {
  return (
    <View accessibilityRole="header" style={{ height: 56, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[2] }}>
      <IconButton icon={backIcon} label={backLabel} size={44} onPress={onBack ?? goBack} />
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: space[2] }}>
        {typeof title === "string" ? (
          <T step="bodyL" weight="medium" numberOfLines={1}>
            {title}
          </T>
        ) : (
          title
        )}
      </View>
      {right}
    </View>
  );
}

export const goBack = () => (router.canGoBack() ? router.back() : router.replace("/"));

/** A pushed sub-page: the header with a back arrow and title, an optional line, then scrolling content. */
export function Page({ title, line, children, testID, right }: { title: string; line?: string; children: ReactNode; testID?: string; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      <ScreenHeader title={title} right={right} />
      <ScrollView testID={testID ?? "page-scroll"} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[8] + insets.bottom }}>
        {line && (
          <T step="body" tone={C.inkSoft} style={{ marginTop: space[2] }}>
            {line}
          </T>
        )}
        {children}
      </ScrollView>
    </View>
  );
}

/** A tab's own screen: a large title with an optional control, then scrolling content. The tab bar sits below. */
export function TabPage({
  title,
  right,
  children,
  testID,
  top,
  onRefresh,
}: {
  title?: string;
  right?: ReactNode;
  children: ReactNode;
  testID?: string;
  top?: ReactNode;
  /** pull to refresh: resolves when the new data is in */
  onRefresh?: () => Promise<unknown>;
}) {
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);
  const pull = useCallback(() => {
    if (!onRefresh) return;
    setRefreshing(true);
    haptic.light();
    // at least half a second, so the spinner reads as an answer, not a flicker
    Promise.all([onRefresh().catch(() => {}), new Promise((r) => setTimeout(r, 500))]).finally(() => setRefreshing(false));
  }, [onRefresh]);
  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      {top}
      <ScrollView
        testID={testID ?? "tab-scroll"}
        contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[7] }}
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={C.inkSoft} colors={[C.hero]} progressBackgroundColor={C.shell} /> : undefined}
      >
        {title !== undefined && (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: space[4], paddingBottom: space[2] }}>
            <T step="title" accessibilityRole="header">
              {title}
            </T>
            {right}
          </View>
        )}
        {children}
      </ScrollView>
    </View>
  );
}

/** A tappable list row: an optional lead (glyph), a title and one sub-line, something on the right. 64pt tall. */
export function ListRow({
  lead,
  title,
  sub,
  right,
  onPress,
  accessibilityLabel,
  first,
  testID,
}: {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  first?: boolean;
  testID?: string;
}) {
  return (
    <PressableScale
      testID={testID}
      onPress={onPress}
      disabled={!onPress}
      haptic={onPress ? "selection" : undefined}
      scaleTo={0.98}
      dim
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      style={(st) => [
        {
          minHeight: 68,
          flexDirection: "row",
          alignItems: "center",
          gap: space[3],
          paddingVertical: space[3],
          borderTopWidth: first ? 0 : 1,
          borderTopColor: C.sand,
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      {lead}
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        {typeof title === "string" ? (
          <T step="body" weight="medium" numberOfLines={1}>
            {title}
          </T>
        ) : (
          title
        )}
        {typeof sub === "string" ? (
          <T step="small" tone={C.inkSoft} numberOfLines={1}>
            {sub}
          </T>
        ) : (
          sub
        )}
      </View>
      {right}
    </PressableScale>
  );
}

/** A small muted heading above a list. */
export function ListLabel({ label, right }: { label: string; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: space[6], paddingBottom: space[1] }}>
      <T step="small" weight="medium" tone={C.inkSoft} accessibilityRole="header">
        {label}
      </T>
      {right}
    </View>
  );
}
