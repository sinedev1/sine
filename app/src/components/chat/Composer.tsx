/**
 * The bottom of the agent thread: optional suggestion chips, a calm note
 * (limit reached, not available), and one text field with a send button.
 * The dock runs to the bottom of the screen under the floating tab bar
 * (`bottomInset` keeps the field clear of it); the agent screen moves it with
 * the keyboard on the UI thread. The bar is a shell dock with a soft shadow
 * falling up onto the thread; the field is a paper well in it; send is the
 * indigo primary with its sheen. Typing re-renders only this component.
 */
import { memo, useState } from "react";
import { Platform, ScrollView, TextInput, View, type ViewStyle } from "react-native";
import { Icon } from "../../brand/Icon";
import { Arrive, haptic, PressableScale } from "../../lib/motion";
import { t as s } from "../../strings";
import { color as C, dockShadow, font, gradient as G, num, radius, space, text, tinted } from "../../theme/tokens";
import { ring, T } from "../primitives";
import { GradientFill } from "../surface";

type St = { pressed?: boolean; hovered?: boolean; focused?: boolean };

export const SuggestionChips = memo(function SuggestionChips({ items, onPick, disabled }: { items: string[]; onPick: (q: string) => void; disabled?: boolean }) {
  if (items.length === 0) return null;
  // a new set of chips arrives as a small rise (4px); the same set stays put
  return (
    <Arrive key={items.join("|")} small>
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={s("chat.suggestions")}
      contentContainerStyle={{ paddingHorizontal: space[4], gap: space[2] }}
      style={{ flexGrow: 0 }}
    >
      {items.map((q) => (
        <PressableScale
          key={q}
          disabled={disabled}
          haptic="selection"
          onPress={() => onPick(q)}
          accessibilityRole="button"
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
}) {
  const [value, setValue] = useState("");
  const canSend = !disabled && !busy && value.trim().length > 0;
  const send = () => {
    if (!canSend) return;
    haptic.light();
    onSend(value);
    setValue("");
  };
  return (
    <View style={{ paddingTop: space[3], paddingBottom: space[3] + bottomInset, gap: space[2], backgroundColor: C.shell, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, ...dockShadow }}>
      {chips && chips.length > 0 && !disabled && (
        <SuggestionChips
          items={chips}
          disabled={busy}
          onPick={(q) => onChip?.(q)}
        />
      )}
      {note ? (
        <T step="small" tone={C.inkSoft} style={{ paddingHorizontal: space[4] }} accessibilityLiveRegion="polite">
          {note}
        </T>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: space[2], paddingHorizontal: space[4] }}>
        <View
          style={{
            flex: 1,
            minHeight: 44,
            justifyContent: "center",
            paddingHorizontal: space[4],
            paddingVertical: Platform.OS === "ios" ? 10 : 6,
            borderRadius: 22,
            backgroundColor: C.paper,
            opacity: disabled ? 0.6 : 1,
          }}
        >
          <TextInput
            testID="chat-input"
            value={value}
            onChangeText={setValue}
            editable={!disabled}
            placeholder={placeholder ?? s("chat.placeholder")}
            placeholderTextColor={C.inkSoft}
            accessibilityLabel={placeholder ?? s("chat.placeholder")}
            multiline
            maxLength={1000}
            returnKeyType="send"
            submitBehavior="submit"
            onSubmitEditing={send}
            enablesReturnKeyAutomatically
            style={[
              text("body"),
              num,
              {
                fontFamily: font.regular,
                maxHeight: 24 * 5,
                paddingTop: 0,
                paddingBottom: 0,
                textAlignVertical: "center",
              },
              Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
            ]}
          />
        </View>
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
              backgroundColor: canSend ? ((st as St).pressed ? C.heroDeep : C.hero) : C.stone,
            } as ViewStyle,
            ring((st as St).focused),
          ]}
        >
          {(st) => (
            <>
              {canSend && !st.pressed && <GradientFill spec={G.buttonHero} radius={radius.round} />}
              <Icon name="arrow-up" size={20} color={C.paper} />
            </>
          )}
        </PressableScale>
      </View>
    </View>
  );
});
