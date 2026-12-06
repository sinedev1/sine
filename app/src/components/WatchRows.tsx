/**
 * The trader's own watches (GET /watches), listed first in "What I'm
 * watching" on the Agent tab. Each row is the summary sine understood, a quiet
 * line ("Paused", or when it last noticed something), and a 44pt "…" button
 * that opens two small actions under the row: Pause (or Resume) and Delete.
 * Changes show at once and are put back if the call fails. A missing route or
 * any failure lists nothing.
 */
import { useEffect, useState } from "react";
import { View, type ViewStyle } from "react-native";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { clockTime } from "../api/chatThread";
import { usePolled } from "../api/hooks";
import { deleteWatch, fetchWatches, pauseWatch, type Watch } from "../api/watches";
import { PressableScale } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { CardButton } from "./chat/ReplyExtras";
import { useToast } from "./overlays";
import { T } from "./primitives";

/* one list for the app: a saved, paused or deleted watch tells every screen showing it to load again */
const listeners = new Set<() => void>();
export const notifyWatchesChanged = () => listeners.forEach((f) => f());

/** The trader's watches, every two minutes and whenever one changes. Null data when the route is missing. */
export function useWatches() {
  const { userId } = useSession();
  const remote = usePolled<Watch[]>(userId ? `watches:${userId}` : null, fetchWatches, 120_000);
  const refresh = remote.refresh;
  useEffect(() => {
    const f = () => void refresh();
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  }, [refresh]);
  return remote;
}

type St = { pressed?: boolean; hovered?: boolean };

function WatchRow({ w, first, onPause, onDelete }: { w: Watch; first: boolean; onPause: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const fired = w.last_fired_at ? clockTime(w.last_fired_at) : "";
  const line = w.paused ? s("watch.paused") : fired ? s("watch.lastFired", { time: fired }) : "";
  return (
    <View testID={`watch-${w.id}`} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: C.hairline }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <View accessible accessibilityLabel={line ? `${w.summary}. ${line}` : w.summary} style={{ flex: 1, paddingVertical: 6, gap: 1 }}>
          <T step="small" tone={w.paused ? C.inkSoft : C.ink}>
            {w.summary}
          </T>
          {line ? (
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {line}
            </T>
          ) : null}
        </View>
        <PressableScale
          testID={`watch-more-${w.id}`}
          onPress={() => setOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={s("watch.moreLabel", { summary: w.summary })}
          accessibilityState={{ expanded: open }}
          style={(st) => ({ width: 44, height: 44, marginRight: -space[3], borderRadius: radius.round, alignItems: "center", justifyContent: "center", backgroundColor: (st as St).pressed || (st as St).hovered || open ? C.sand : "transparent" }) as ViewStyle}
        >
          <Ellipsis size={18} color={C.inkSoft} strokeWidth={2} />
        </PressableScale>
      </View>
      {open && (
        <View style={{ flexDirection: "row", gap: space[2], paddingBottom: space[2] }}>
          <CardButton
            testID={`watch-pause-${w.id}`}
            label={w.paused ? s("watch.resume") : s("watch.pause")}
            hint=""
            onPress={() => {
              setOpen(false);
              onPause();
            }}
          />
          <CardButton
            testID={`watch-delete-${w.id}`}
            label={s("watch.delete")}
            hint=""
            onPress={() => {
              setOpen(false);
              onDelete();
            }}
          />
        </View>
      )}
    </View>
  );
}

/** The trader's own watches, or nothing. `watches` comes from useWatches (the card also needs it to leave them out of the rest). */
export function WatchRows({ watches }: { watches: Watch[] }) {
  const toast = useToast();
  // optimistic: a paused or deleted watch shows so at once; put back if the call fails
  const [paused, setPaused] = useState<Map<string, boolean>>(new Map());
  const [gone, setGone] = useState<Set<string>>(new Set());
  const fail = () => toast({ text: s("watch.changeFailed"), icon: "info", tone: "plain" });
  const rows = watches.filter((w) => !gone.has(w.id)).map((w) => (paused.has(w.id) ? { ...w, paused: paused.get(w.id)! } : w));
  if (rows.length === 0) return null;

  const togglePause = (w: Watch) => {
    const next = !w.paused;
    setPaused((m) => new Map(m).set(w.id, next));
    pauseWatch(w.id, next)
      .then(() => notifyWatchesChanged())
      .catch(() => {
        setPaused((m) => {
          const n = new Map(m);
          n.delete(w.id);
          return n;
        });
        fail();
      });
  };
  const remove = (w: Watch) => {
    setGone((g) => new Set(g).add(w.id));
    deleteWatch(w.id)
      .then(() => notifyWatchesChanged())
      .catch(() => {
        setGone((g) => {
          const n = new Set(g);
          n.delete(w.id);
          return n;
        });
        fail();
      });
  };

  return (
    <View testID="watch-rows">
      {rows.map((w, i) => (
        <WatchRow key={w.id} w={w} first={i === 0} onPause={() => togglePause(w)} onDelete={() => remove(w)} />
      ))}
    </View>
  );
}
