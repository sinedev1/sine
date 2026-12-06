/**
 * Controls for the account screens: switch, choice row, text field, hidden
 * value, section header, setting row and the sub-page scaffold. Built from the
 * same tokens as the ticket: flat fills, hairlines, round radius, 44pt targets.
 * Also the screen scaffolds: the pushed page, the tab page and the list row.
 */
import { useCallback, useState, type ReactNode } from "react";
import { Platform, Pressable, RefreshControl, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle } from "react-native-reanimated";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t as s } from "../strings";
import { color as C, elevation, font, num, radius, screenMargin, space, text } from "../theme/tokens";
import { useSession } from "../session/SessionProvider";
import { Arrive, haptic, motion, PressableScale, ScrollHairline, SlidingLabel, useProgress, useScrollHairline, useSlidingSelection } from "../lib/motion";
import { Icon, type IconName } from "../brand/Icon";
import { IconButton, ring, T } from "./primitives";
import { useTabBarSpace } from "./TabBar";

type St = { hovered?: boolean; focused?: boolean; pressed?: boolean };

/** On and off. A 52 by 32 track: ink when on, stone when off, paper knob. The knob slides and the track eases its colour over 200ms (swell). */
export function Toggle({ value, onChange, label, hint, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  const on = useProgress(value, motion.colour);
  // the knob slides 20pt (52 track, 3 padding, 26 knob)
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: on.value * 20 }] }));
  const track = useAnimatedStyle(() => ({ backgroundColor: disabled ? C.sand : interpolateColor(on.value, [0, 1], [C.stone, C.ink]) }));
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
      style={(st) => [{ width: 52, height: 32, borderRadius: radius.round }, ring((st as St).focused)]}
    >
      <Animated.View style={[{ flex: 1, borderRadius: radius.round, padding: 3, justifyContent: "center" }, track]}>
        <Animated.View style={[{ width: 26, height: 26, borderRadius: radius.round, backgroundColor: C.paper }, knob]} />
      </Animated.View>
    </Pressable>
  );
}

/** One option of a Choice: the ink fill and the label colour ease in and out over 200ms (swell). */
function ChoicePill({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const p = useProgress(on, motion.colour);
  const fill = useAnimatedStyle(() => ({ opacity: p.value }));
  const words = useAnimatedStyle(() => ({ color: interpolateColor(p.value, [0, 1], [C.ink, C.paper]) }));
  return (
    <PressableScale
      haptic="selection"
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      hitSlop={{ top: 2, bottom: 2 }}
      style={(st) => [
        {
          minHeight: 40,
          paddingHorizontal: space[4],
          borderRadius: radius.round,
          borderWidth: 1,
          borderColor: on || (st as St).hovered ? C.ink : C.stone,
          backgroundColor: (st as St).hovered && !on ? C.sand : "transparent",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.ink }, fill]} />
      <Animated.Text style={[text("small", { weight: "medium" }), words]}>{label}</Animated.Text>
    </PressableScale>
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
      {options.map((o) => (
        <ChoicePill key={String(o.value)} label={o.label} on={o.value === value} onPress={() => onChange(o.value)} />
      ))}
    </View>
  );
}

export type SegmentOption<V extends string | number> = { value: V; label: string; icon?: IconName; spoken?: string; tone?: string };

/**
 * One choice out of a few, with a fill that slides to the chosen one over
 * 320ms (swell) and labels that ease their colour as it passes. Three looks:
 * - `pills`: sand pills, an ink fill (sort: Top, Movers, Funding)
 * - `quiet`: bare words, an ink fill (chart timeframes)
 * - `track`: a sand track, a paper fill, each option in its own tone (Long, Short)
 */
export function Segmented<V extends string | number>({
  options,
  value,
  onChange,
  label,
  look = "pills",
  spread,
  itemWidth,
  height = 36,
  testID,
}: {
  options: SegmentOption<V>[];
  value: V;
  onChange: (v: V) => void;
  label: string;
  look?: "pills" | "quiet" | "track";
  /** spread the options across the row */
  spread?: boolean;
  /** a fixed width per option (the track) */
  itemWidth?: number;
  height?: number;
  testID?: string;
}) {
  const sel = useSlidingSelection(value);
  const track = look === "track";
  const fill = track ? C.paper : C.ink;
  return (
    <View
      testID={testID}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[
        { flexDirection: "row", gap: track ? 0 : space[2] },
        spread ? { justifyContent: "space-between" } : null,
        track ? { padding: 3, borderRadius: radius.round, backgroundColor: C.sand, alignSelf: "center" } : null,
      ]}
    >
      {/* the pills look: a sand slot behind each option, under the sliding fill */}
      {look === "pills" &&
        options.map((o) => {
          const b = sel.boxes[String(o.value)];
          return b ? <View key={`slot:${String(o.value)}`} pointerEvents="none" style={{ position: "absolute", top: 0, left: b.x, width: b.w, height, borderRadius: radius.round, backgroundColor: C.sand }} /> : null;
        })}
      {/* on the track the paper fill is a small raised knob */}
      {sel.ready && <Animated.View pointerEvents="none" style={[{ position: "absolute", top: track ? 3 : 0, left: 0, height, borderRadius: radius.round, backgroundColor: fill }, track ? KNOB_LIFT : null, sel.indicator]} />}
      {options.map((o) => {
        const on = o.value === value;
        const onTone = track ? (o.tone ?? C.ink) : C.paper;
        const offTone = look === "pills" ? C.ink : C.inkSoft;
        return (
          <Pressable
            key={String(o.value)}
            onLayout={sel.measure(o.value)}
            onPress={() => {
              if (on) return;
              haptic.selection();
              onChange(o.value);
            }}
            accessibilityRole="radio"
            accessibilityLabel={o.spoken ?? o.label}
            accessibilityState={{ checked: on }}
            hitSlop={{ top: Math.max(0, (44 - height) / 2), bottom: Math.max(0, (44 - height) / 2) }}
            style={(st) => {
              const s2 = st as St;
              let bg: string = "transparent";
              if (!sel.ready) bg = on ? fill : look === "pills" ? C.sand : "transparent";
              else if (!on && (s2.hovered || s2.pressed)) bg = look === "quiet" ? C.sand : C.stone;
              return [
                {
                  minHeight: height,
                  width: itemWidth,
                  paddingHorizontal: itemWidth ? 0 : space[3],
                  borderRadius: radius.round,
                  backgroundColor: bg,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: space[2],
                } as ViewStyle,
                ring(s2.focused),
              ];
            }}
          >
            {o.icon && <Icon name={o.icon} size={18} color={on ? onTone : offTone} />}
            <SlidingLabel x={sel.x} w={sel.w} box={sel.boxes[String(o.value)] ?? null} selected={on} on={onTone} off={offTone} numberOfLines={1} style={text("small", { weight: "medium" })}>
              {o.label}
            </SlidingLabel>
          </Pressable>
        );
      })}
    </View>
  );
}

const KNOB_LIFT = { ...elevation.raised, shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } };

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
export function HiddenValue({ step = "body", compact, onDark }: { step?: "body" | "small" | "subtitle"; compact?: boolean; /** paper dots and words, for the indigo hero */ onDark?: boolean }) {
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
          <View key={i} style={{ width: step === "subtitle" ? 9 : 6, height: step === "subtitle" ? 9 : 6, borderRadius: 9, backgroundColor: onDark ? "rgba(242, 236, 225, 0.6)" : C.stone }} />
        ))}
      </View>
      {!compact && (
        <T step={step === "subtitle" ? "small" : "label"} weight="medium" tone={onDark ? C.paper : C.inkSoft} style={{ textDecorationLine: "underline" }}>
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

/** Label and sentence on the left, control on the right, a sand hairline above (as every row on the page). */
export function SettingRow({ label, line, control, below }: { label: string; line?: string; control?: ReactNode; below?: ReactNode }) {
  return (
    <View style={{ paddingVertical: space[4], borderTopWidth: 1, borderTopColor: C.sand, gap: space[3] }}>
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
      <IconButton icon="minus" iconSize={18} size={36} label={`${label}: less`} onPress={() => onChange(clamp(value - step))} hoverFill={C.stone} haptic="selection" />
      <T step="small" weight="medium" figures style={{ minWidth: 48, textAlign: "center" }}>
        {format(value)}
      </T>
      <IconButton icon="plus" iconSize={18} size={36} label={`${label}: more`} onPress={() => onChange(clamp(value + step))} hoverFill={C.stone} haptic="selection" />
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

/**
 * A pushed sub-page: the header with a back arrow and title, an optional line,
 * then scrolling content. A hairline fades in under the header once content
 * scrolls beneath it. The content arrives as one block (fade and 12px rise);
 * `arrive={false}` for a page that staggers its own sections.
 */
export function Page({ title, line, children, testID, right, arrive = true }: { title: string; line?: string; children: ReactNode; testID?: string; right?: ReactNode; arrive?: boolean }) {
  const insets = useSafeAreaInsets();
  const { scrollProps, hairline } = useScrollHairline();
  const body = (
    <>
      {line && (
        <T step="body" tone={C.inkSoft} style={{ marginTop: space[2] }}>
          {line}
        </T>
      )}
      {children}
    </>
  );
  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }}>
      <ScreenHeader title={title} right={right} />
      <ScrollHairline style={hairline} />
      <Animated.ScrollView {...scrollProps} testID={testID ?? "page-scroll"} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: screenMargin, paddingBottom: space[8] + insets.bottom }}>
        {arrive ? <Arrive>{body}</Arrive> : body}
      </Animated.ScrollView>
    </View>
  );
}

/**
 * A tab's own screen: a large title with an optional control, then scrolling
 * content. The tab bar sits below. The title arrives first; a hairline fades
 * in at the top once content scrolls under the status bar.
 */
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
  // the floating tab bar covers the bottom of the page: the list ends clear of it
  const barSpace = useTabBarSpace();
  const [refreshing, setRefreshing] = useState(false);
  const { scrollProps, hairline } = useScrollHairline();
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
      <ScrollHairline style={hairline} />
      <Animated.ScrollView
        {...scrollProps}
        testID={testID ?? "tab-scroll"}
        // the screen margin (20), and a bottom inset that already holds the bar, the safe area and breathing room
        contentContainerStyle={{ paddingHorizontal: screenMargin, paddingBottom: barSpace + space[2] }}
        scrollIndicatorInsets={{ bottom: barSpace }}
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={C.inkSoft} colors={[C.hero]} progressBackgroundColor={C.shell} /> : undefined}
      >
        {title !== undefined && (
          <Arrive style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: space[4], paddingBottom: space[2] }}>
            <T step="pageTitle" accessibilityRole="header">
              {title}
            </T>
            {right}
          </Arrive>
        )}
        {children}
      </Animated.ScrollView>
    </View>
  );
}

/**
 * A tappable list row: an optional lead (glyph), a title and one sub-line, something on the right. 68pt tall; `roomy` is 76pt with more air between the parts.
 * `dividerInset`: the divider above starts this far in (at the text column, not under the glyph) in the quieter `hairline` tone.
 * `dense`: 64pt with 12pt padding (the Markets list), still well over the 44pt target.
 */
export function ListRow({
  lead,
  title,
  sub,
  right,
  onPress,
  accessibilityLabel,
  first,
  testID,
  roomy,
  dense,
  dividerInset,
}: {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  first?: boolean;
  testID?: string;
  roomy?: boolean;
  dense?: boolean;
  dividerInset?: number;
}) {
  const inset = dividerInset !== undefined;
  return (
    <PressableScale
      testID={testID}
      onPress={onPress}
      disabled={!onPress}
      scaleTo={0.98}
      dim
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      style={(st) => [
        {
          minHeight: dense ? 64 : roomy ? 76 : 68,
          flexDirection: "row",
          alignItems: "center",
          gap: dense ? space[3] : roomy ? space[4] : space[3],
          paddingVertical: dense ? space[3] : roomy ? space[4] : space[3],
          borderTopWidth: first || inset ? 0 : 1,
          borderTopColor: C.sand,
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      {inset && !first && <View pointerEvents="none" style={{ position: "absolute", top: 0, left: dividerInset, right: 0, height: 1, backgroundColor: C.hairline }} />}
      {lead}
      <View style={{ flex: 1, gap: roomy ? space[1] : 2, minWidth: 0 }}>
        {typeof title === "string" ? (
          <T step="body" weight="medium" numberOfLines={1}>
            {title}
          </T>
        ) : (
          title
        )}
        {typeof sub === "string" ? (
          <T step="small" tone={C.inkSoft} numberOfLines={2}>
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
