/**
 * The bottom of the agent thread: optional suggestion chips, a calm note
 * (limit reached, not available), and one text field with a send button.
 * The dock runs to the bottom of the screen under the floating tab bar
 * (`bottomInset` keeps the field clear of it); the agent screen moves it with
 * the keyboard on the UI thread. The bar is a shell dock with a soft shadow
 * falling up onto the thread; the field is a paper well with a stone edge
 * (indigo while focused), so it reads clearly against the dock; send is the
 * indigo primary with its sheen, and a sand circle with a visible arrow when
 * there is nothing to send. The field grows to four lines, then scrolls. On
 * the web, Enter sends and Shift+Enter starts a new line. The chips scroll
 * sideways from a 16pt margin and fade out at the trailing edge, and step
 * aside while the trader is typing. Typing re-renders only this component.
 */
import { memo, useEffect, useId, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type TextInputKeyPressEvent, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Icon } from "../../brand/Icon";
import { Arrive, haptic, PressableScale } from "../../lib/motion";
import { t as s } from "../../strings";
import { color as C, dockShadow, font, gradient as G, num, radius, space, text, tinted } from "../../theme/tokens";
import { ring, T } from "../primitives";
import { GradientFill } from "../surface";

type St = { pressed?: boolean; hovered?: boolean; focused?: boolean };

/** body line height: the field grows to four of these, then scrolls */
const LINE = 24;
const MAX_LINES = 4;
const FADE_W = 32;

/** The dock colour fading in over the chips' trailing edge, so a cut-off chip reads as "more this way". */
function EdgeFade() {
  const id = `f${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: FADE_W }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={C.shell} stopOpacity={0} />
            <Stop offset="1" stopColor={C.shell} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

export const SuggestionChips = memo(function SuggestionChips({ items, onPick, disabled }: { items: string[]; onPick: (q: string) => void; disabled?: boolean }) {
  if (items.length === 0) return null;
  // a new set of chips arrives as a small rise (4px); the same set stays put
  return (
    <Arrive key={items.join("|")} small>
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          accessibilityLabel={s("chat.suggestions")}
          contentContainerStyle={{ paddingLeft: space[4], paddingRight: space[4] + FADE_W / 2, gap: space[2] }}
          style={{ flexGrow: 0 }}
        >
          {items.map((q) => (
            <PressableScale
              key={q}
              disabled={disabled}
              haptic="selection"
              onPress={() => onPick(q)}
              accessibilityRole="button"
              hitSlop={{ top: 4, bottom: 4 }}
              style={(st) => [
                {
                  minHeight: 36,
                  maxWidth: 300,
                  justifyContent: "center",
                  paddingHorizontal: space[3],
                  borderRadius: radius.round,
                  borderWidth: 1,
                  borderColor: C.stone,
                  backgroundColor: (st as St).pressed || (st as St).hovered ? C.sand : C.paper,
                  opacity: disabled ? 0.5 : 1,
                } as ViewStyle,
                ring((st as St).focused),
              ]}
            >
              <T step="small" weight="medium" numberOfLines={1}>
                {q}
              </T>
            </PressableScale>
          ))}
        </ScrollView>
        <EdgeFade />
      </View>
    </Arrive>
  );
});

export const Composer = memo(function Composer({
  onSend,
  disabled,
  busy,
  note,
  chips,
  onChip,
  placeholder,
  bottomInset = 0,
  focusSignal = 0,
  onBlurEmpty,
}: {
  onSend: (text: string) => void;
  /** no typing at all (not available, limit reached, signed out) */
  disabled?: boolean;
  /** a reply is on its way: typing is fine, sending waits */
  busy?: boolean;
  /** a calm line above the field */
  note?: string | null;
  chips?: string[];
  onChip?: (q: string) => void;
  /** the field's prompt; defaults to the general one */
  placeholder?: string;
  /** space under the field for what floats over the dock's bottom (the tab bar) */
  bottomInset?: number;
  /** each new value puts the cursor in the field ("Watch for something") */
  focusSignal?: number;
  /** the field lost focus with nothing typed */
  onBlurEmpty?: () => void;
}) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // web: a textarea does not grow by itself; size it from its content (one to four lines)
  const [webH, setWebH] = useState(LINE);
  useEffect(() => {
    if (focusSignal === 0) return;
    // after the tap that asked for it has finished, so the pressed button does not take the focus back
    const id = setTimeout(() => input.current?.focus(), 60);
    return () => clearTimeout(id);
  }, [focusSignal]);
  const typing = value.trim().length > 0;
  const canSend = !disabled && !busy && typing;
  const send = () => {
    if (!canSend) return;
    haptic.light();
    onSend(value);
    setValue("");
    setWebH(LINE);
  };
  // web: Enter sends, Shift+Enter is a new line (native keyboards send from their return key)
  const onKeyPress =
    Platform.OS === "web"
      ? (e: TextInputKeyPressEvent) => {
          const ne = e.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean };
          if (ne.key !== "Enter" || ne.shiftKey || ne.isComposing) return;
          (e as unknown as { preventDefault?: () => void }).preventDefault?.();
          send();
        }
      : undefined;
  return (
    <View style={{ paddingTop: space[3], paddingBottom: space[3] + bottomInset, gap: space[2], backgroundColor: C.shell, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, ...dockShadow }}>
      {chips && chips.length > 0 && !disabled && !typing && <SuggestionChips items={chips} disabled={busy} onPick={(q) => onChip?.(q)} />}
      {note ? (
        <T step="small" tone={C.inkSoft} style={{ paddingHorizontal: space[4] }} accessibilityLiveRegion="polite">
          {note}
        </T>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: space[2], paddingHorizontal: space[4] }}>
        {/* the whole well focuses the field, not only its text line */}
        <Pressable
          onPress={() => input.current?.focus()}
          disabled={disabled}
          accessible={false}
          style={{
            flex: 1,
            minHeight: 44,
            justifyContent: "center",
            paddingHorizontal: space[4],
            paddingVertical: Platform.OS === "ios" ? 9 : 5,
            borderRadius: 22,
            borderWidth: 1,
            borderColor: focused && !disabled ? C.hero : C.stone,
            backgroundColor: C.paper,
            opacity: disabled ? 0.6 : 1,
          }}
        >
          <TextInput
            ref={input}
            testID="chat-input"
            value={value}
            onChangeText={setValue}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              if (!value.trim()) onBlurEmpty?.();
            }}
            editable={!disabled}
            placeholder={placeholder ?? s("chat.placeholder")}
            placeholderTextColor={C.inkSoft}
            accessibilityLabel={placeholder ?? s("chat.placeholder")}
            multiline
            scrollEnabled
            maxLength={1000}
            returnKeyType="send"
            submitBehavior={Platform.OS === "web" ? undefined : "submit"}
            onSubmitEditing={Platform.OS === "web" ? undefined : send}
            onKeyPress={onKeyPress}
            {...(Platform.OS === "web"
              ? {
                  numberOfLines: 1,
                  onContentSizeChange: (e: { nativeEvent: { contentSize: { height: number } } }) =>
                    setWebH(Math.min(LINE * MAX_LINES, Math.max(LINE, Math.ceil(e.nativeEvent.contentSize.height / LINE) * LINE))),
                }
              : null)}
            enablesReturnKeyAutomatically
            style={[
              text("body"),
              num,
              {
                fontFamily: font.regular,
                maxHeight: LINE * MAX_LINES,
                ...(Platform.OS === "web" ? { height: value ? webH : LINE } : null),
                paddingTop: 0,
                paddingBottom: 0,
                textAlignVertical: "center",
              },
              Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
            ]}
          />
        </Pressable>
        <PressableScale
          testID="chat-send"
          onPress={send}
          disabled={!canSend}
          scaleTo={0.92}
          accessibilityRole="button"
          accessibilityLabel={s("chat.send")}
          accessibilityState={{ disabled: !canSend }}
          hitSlop={4}
          lift={canSend ? tinted(C.hero) : undefined}
          style={(st) => [
            {
              width: 44,
              height: 44,
              borderRadius: radius.round,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: canSend ? ((st as St).pressed ? C.heroDeep : C.hero) : C.sand,
              borderWidth: canSend ? 0 : 1,
              borderColor: C.stone,
            } as ViewStyle,
            ring((st as St).focused),
          ]}
        >
          {(st) => (
            <>
              {canSend && !st.pressed && <GradientFill spec={G.buttonHero} radius={radius.round} />}
              {/* an up arrow's weight sits in its head: one point lower reads as centred */}
              <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", paddingTop: 1 }]} pointerEvents="none">
                <Icon name="arrow-up" size={20} strokeWidth={2.4} color={canSend ? C.paper : C.inkSoft} />
              </View>
            </>
          )}
        </PressableScale>
      </View>
    </View>
  );
});
