/**
 * The bottom of the agent thread: optional suggestion chips, a calm note
 * (limit reached, not available), and one text field with a send button.
 * Sits above the tab bar; the screen's KeyboardAvoidingView lifts it.
 */
import { useState } from "react";
import { Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Icon } from "../../brand/Icon";
import { t as s } from "../../strings";
import { color as C, font, num, radius, space, text } from "../../theme/tokens";
import { T } from "../primitives";

function tap() {
  if (Platform.OS === "web") return;
  try {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  } catch {
    // haptics are a nicety; a device without them sends just the same
  }
}

export function SuggestionChips({ items, onPick, disabled }: { items: string[]; onPick: (q: string) => void; disabled?: boolean }) {
  if (items.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={s("chat.suggestions")}
      contentContainerStyle={{ paddingHorizontal: space[4], gap: space[2] }}
      style={{ flexGrow: 0 }}
    >
      {items.map((q) => (
        <Pressable
          key={q}
          disabled={disabled}
          onPress={() => onPick(q)}
          accessibilityRole="button"
          style={({ pressed }) => ({
            minHeight: 36,
            justifyContent: "center",
            paddingHorizontal: space[3],
            borderRadius: radius.round,
            borderWidth: 1,
            borderColor: C.stone,
            backgroundColor: pressed ? C.sand : C.paper,
            opacity: disabled ? 0.5 : 1,
          })}
        >
          <T step="small" weight="medium" numberOfLines={1}>
            {q}
          </T>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export function Composer({
  onSend,
  disabled,
  busy,
  note,
  chips,
  onChip,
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
}) {
  const [value, setValue] = useState("");
  const canSend = !disabled && !busy && value.trim().length > 0;
  const send = () => {
    if (!canSend) return;
    tap();
    onSend(value);
    setValue("");
  };
  return (
    <View style={{ paddingTop: space[2], paddingBottom: space[2], gap: space[2], backgroundColor: C.paper }}>
      {chips && chips.length > 0 && !disabled && (
        <SuggestionChips
          items={chips}
          disabled={busy}
          onPick={(q) => {
            tap();
            onChip?.(q);
          }}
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
            backgroundColor: C.shell,
            borderWidth: 1,
            borderColor: C.sand,
            opacity: disabled ? 0.6 : 1,
          }}
        >
          <TextInput
            testID="chat-input"
            value={value}
            onChangeText={setValue}
            editable={!disabled}
            placeholder={s("chat.placeholder")}
            placeholderTextColor={C.inkSoft}
            accessibilityLabel={s("chat.placeholder")}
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
        <Pressable
          testID="chat-send"
          onPress={send}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel={s("chat.send")}
          accessibilityState={{ disabled: !canSend }}
          hitSlop={4}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: radius.round,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: canSend ? (pressed ? C.heroDeep : C.ink) : C.stone,
          })}
        >
          <Icon name="arrow-up" size={20} color={C.paper} />
        </Pressable>
      </View>
    </View>
  );
}
