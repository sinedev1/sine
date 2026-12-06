/**
 * One group of what sine remembers: its title, a card of items, and for a
 * read-only group one quiet line saying where to change them.
 *
 * Each item is its words, then where it came from and when. An item the
 * trader can change has a 44pt "…" button that opens Edit and Remove under
 * it (the WatchRows pattern); Edit swaps the words for a field with Save and
 * Cancel. Removing asks first (the screen owns the dialog).
 */
import { useState } from "react";
import { View, type ViewStyle } from "react-native";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { cleanNote, MAX_NOTE, originLine, type MemoryGroup, type MemoryItem } from "../api/memory";
import { PressableScale } from "../lib/motion";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { CardButton } from "./chat/ReplyExtras";
import { ListLabel, TextField } from "./controls";
import { T } from "./primitives";
import { Card } from "./surface";

type St = { pressed?: boolean; hovered?: boolean };

/** Where read-only things of this group are changed, when the group is a known one. */
function placeFor(key: string): string | null {
  const k = key.toLowerCase();
  if (k.includes("rule") || k.includes("setting") || k.includes("preference")) return s("mem.placeSettings");
  if (k.includes("playbook")) return s("mem.placePlaybooks");
  if (k.includes("plan") || k.includes("thesis")) return s("mem.placePlans");
  return null;
}

function ItemRow({ item, first, onSave, onRemove }: { item: MemoryItem; first: boolean; onSave: (text: string) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const origin = originLine(item);
  const can = item.editable || item.removable;

  if (draft !== null) {
    const clean = cleanNote(draft);
    return (
      <View testID={`memory-edit-${item.id}`} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: C.sand, paddingVertical: space[3], gap: space[2] }}>
        <TextField
          value={draft}
          onChangeText={setDraft}
          multiline
          maxLength={MAX_NOTE}
          autoFocus
          accessibilityLabel={s("mem.editLabel")}
        />
        <View style={{ flexDirection: "row", gap: space[2] }}>
          <CardButton
            testID={`memory-save-${item.id}`}
            label={s("mem.save")}
            hint=""
            onPress={() => {
              if (!clean) return;
              setDraft(null);
              if (clean !== item.text) onSave(clean);
            }}
          />
          <CardButton label={s("mem.cancel")} hint="" onPress={() => setDraft(null)} />
        </View>
      </View>
    );
  }

  return (
    <View testID={`memory-${item.id}`} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: C.sand }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <View accessible accessibilityLabel={origin ? `${item.text}. ${origin}` : item.text} style={{ flex: 1, minWidth: 0, paddingVertical: space[3], gap: 2 }}>
          <T step="body" figures>
            {item.text}
          </T>
          {origin ? (
            <T step="small" tone={C.inkSoft} figures>
              {origin}
            </T>
          ) : null}
        </View>
        {can ? (
          <PressableScale
            testID={`memory-more-${item.id}`}
            onPress={() => setOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={s("mem.more", { text: item.text })}
            accessibilityState={{ expanded: open }}
            style={(st) => ({ width: 44, height: 44, marginRight: -space[3], borderRadius: radius.round, alignItems: "center", justifyContent: "center", backgroundColor: (st as St).pressed || (st as St).hovered || open ? C.sand : "transparent" }) as ViewStyle}
          >
            <Ellipsis size={18} color={C.inkSoft} strokeWidth={2} />
          </PressableScale>
        ) : null}
      </View>
      {open && (
        <View style={{ flexDirection: "row", gap: space[2], paddingBottom: space[3] }}>
          {item.editable ? (
            <CardButton
              testID={`memory-editbtn-${item.id}`}
              label={s("mem.edit")}
              hint=""
              onPress={() => {
                setOpen(false);
                setDraft(item.text);
              }}
            />
          ) : null}
          {item.removable ? (
            <CardButton
              testID={`memory-remove-${item.id}`}
              label={s("mem.remove")}
              hint=""
              onPress={() => {
                setOpen(false);
                onRemove();
              }}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

export function MemoryGroupCard({ group, onSave, onRemove }: { group: MemoryGroup; onSave: (item: MemoryItem, text: string) => void; onRemove: (item: MemoryItem) => void }) {
  const readOnly = group.items.every((i) => !i.editable && !i.removable);
  const place = placeFor(group.key);
  return (
    <View testID={`memory-group-${group.key}`}>
      <ListLabel label={group.title} />
      <Card>
        {group.items.map((item, i) => (
          <ItemRow key={item.id} item={item} first={i === 0} onSave={(text) => onSave(item, text)} onRemove={() => onRemove(item)} />
        ))}
      </Card>
      {readOnly ? (
        <T step="small" tone={C.inkSoft} style={{ marginTop: space[2], paddingHorizontal: space[1] }}>
          {place ? s("mem.readOnly", { place }) : s("mem.readOnlyAny")}
        </T>
      ) : null}
    </View>
  );
}
