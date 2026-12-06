/**
 * What sine remembers (GET /agent/memory): one field on top for a note of the
 * trader's own (POST /agent/memory), then each group with its items, each
 * saying where it came from and when. The trader's notes can be edited
 * (PUT) and removed (DELETE, after a calm confirm); things derived from
 * records are read-only and the group says where to change them.
 *
 * Changes show at once and are put back if the call fails. When the route is
 * missing or fails, the screen says so in one calm line and offers nothing
 * to change.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { addNote, cleanNote, editNote, fetchMemory, MAX_NOTE, removeNote, replaceItem, type Memory, type MemoryItem } from "../api/memory";
import { usePolled } from "../api/hooks";
import { Page, TextField } from "../components/controls";
import { MemoryGroupCard } from "../components/MemoryRows";
import { ConfirmDialog, useToast } from "../components/overlays";
import { EmptyState } from "../components/Positions";
import { Button, T } from "../components/primitives";
import { Arrive, RowsSkeleton } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";

export default function MemoryScreen() {
  const { userId } = useSession();
  const remote = usePolled<Memory>(userId ? `memory:${userId}` : null, fetchMemory, 300_000);
  const toast = useToast();
  // local edits over the last answer, until the next answer replaces them
  const [local, setLocal] = useState<{ base: Memory; m: Memory } | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<MemoryItem | null>(null);

  const base = remote.data;
  const m = base && local && local.base === base ? local.m : base;
  const set = (next: Memory) => base && setLocal({ base, m: next });

  const failed = () => toast({ text: s("mem.changeFailed"), icon: "info", tone: "plain" });

  const save = (item: MemoryItem, text: string) => {
    if (!m) return;
    const before = m;
    set(replaceItem(m, item.id, { ...item, text }));
    editNote(item.id, text)
      .then((next) => {
        if (next) set(replaceItem(before, item.id, next));
      })
      .catch(() => {
        set(before);
        failed();
      });
  };

  const remove = (item: MemoryItem) => {
    if (!m) return;
    const before = m;
    set(replaceItem(m, item.id, null));
    removeNote(item.id)
      .then(() => remote.refresh())
      .catch(() => {
        set(before);
        failed();
      });
  };

  const add = () => {
    const text = cleanNote(note);
    if (!text || saving) return;
    setSaving(true);
    addNote(text)
      .then(() => {
        setNote("");
        toast({ text: s("mem.added"), icon: "check", tone: "plain" });
        return remote.refresh();
      })
      .catch(() => toast({ text: s("mem.addFailed"), icon: "info", tone: "plain" }))
      .finally(() => setSaving(false));
  };

  return (
    <Page title={s("mem.title")} line={m ? s("mem.line") : undefined} testID="memory" arrive={false}>
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : remote.loading && !m ? (
        <View accessibilityLabel={s("mem.loading")} style={{ marginTop: space[4] }}>
          <RowsSkeleton rows={3} />
        </View>
      ) : !m ? (
        <T step="body" tone={C.inkSoft} style={{ marginTop: space[4] }} testID="memory-missing">
          {s("mem.missing")}
        </T>
      ) : (
        <>
          <Arrive style={{ marginTop: space[4], gap: space[3] }}>
            <TextField
              testID="memory-note"
              value={note}
              onChangeText={setNote}
              placeholder={s("mem.addPlaceholder")}
              accessibilityLabel={s("mem.addLabel")}
              maxLength={MAX_NOTE}
              returnKeyType="done"
              onSubmitEditing={add}
            />
            {cleanNote(note) ? <Button label={saving ? s("mem.adding") : s("mem.add")} tone="hero" icon="plus" disabled={saving} onPress={add} /> : null}
          </Arrive>
          {m.groups.length === 0 ? (
            <Arrive index={1}>
              <T step="body" tone={C.inkSoft} style={{ marginTop: space[5], paddingHorizontal: space[1] }} testID="memory-empty">
                {s("mem.empty")}
              </T>
            </Arrive>
          ) : (
            m.groups.map((g, i) => (
              <Arrive key={g.key} index={i + 1}>
                <MemoryGroupCard group={g} onSave={save} onRemove={(item) => setRemoving(item)} />
              </Arrive>
            ))
          )}
        </>
      )}
      <ConfirmDialog
        visible={removing !== null}
        title={s("mem.removeTitle")}
        body={removing ? `“${removing.text}”` : ""}
        note={s("mem.removeBody")}
        confirmLabel={s("mem.remove")}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const item = removing;
          setRemoving(null);
          if (item) remove(item);
        }}
      />
    </Page>
  );
}
