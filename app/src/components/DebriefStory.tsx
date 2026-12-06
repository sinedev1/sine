/**
 * The debrief data hook and the market screen's "Story" disclosure.
 *
 * useDebrief: GET /positions/:id/debrief, answered from the short cache when
 * the close sheet already asked. `missing` when the endpoint or the debrief
 * is not there (the caller shows a calm state or nothing), `failed` for any
 * other failure (the caller may offer to try again).
 *
 * StoryDisclosure: for an OPEN position, one quiet row at the foot of the
 * position details, "Story · 4 events", collapsed by default; a tap shows the
 * same timeline as the closed-trade screen. It asks each time the screen
 * gains focus, and shows nothing at all unless the backend answers for an
 * open position with at least two events (a story of one event is only the
 * opening, which the details already say).
 */
import { useCallback, useEffect, useState } from "react";
import { View, type ViewStyle } from "react-native";
import { useFocusEffect } from "expo-router";
import { Icon } from "../brand/Icon";
import { cachedDebrief, fetchDebrief, type Debrief } from "../api/debrief";
import { PressableScale } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { PositionStory } from "./PositionStory";
import { ring, T } from "./primitives";

export type DebriefState = { phase: "loading" | "ready" | "missing" | "failed"; data: Debrief | null; retry: () => void };

/** Whether to ask for money the trader hides: only while they have revealed it for now (as the recap does). */
export function useRevealParam(): boolean {
  const { revealed, hide } = useSession();
  return revealed && hide !== "show";
}

export function useDebrief(id: string | null): DebriefState {
  const reveal = useRevealParam();
  const [st, setSt] = useState<{ key: string; phase: DebriefState["phase"]; data: Debrief | null } | null>(null);
  const [tick, setTick] = useState(0);
  const key = id ? `${id}|${reveal}|${tick}` : null;
  // the close sheet may have asked a moment ago: that answer shows at once
  const kept = id && tick === 0 ? cachedDebrief(id, reveal) : undefined;
  const fromCache = kept !== undefined;
  useEffect(() => {
    if (!id || !key || fromCache) return;
    let alive = true;
    fetchDebrief(id, reveal)
      .then((data) => alive && setSt({ key, phase: data ? "ready" : "missing", data }))
      .catch(() => alive && setSt({ key, phase: "failed", data: null }));
    return () => {
      alive = false;
    };
  }, [id, reveal, tick, key, fromCache]);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  if (fromCache) return { phase: kept ? "ready" : "missing", data: kept, retry };
  if (!st || st.key !== key) return { phase: "loading", data: null, retry };
  return { phase: st.phase, data: st.data, retry };
}

/** The open position's story, behind one collapsed row inside the position details card. */
export function StoryDisclosure({ positionId, hidden }: { positionId: string; hidden: boolean }) {
  const reveal = useRevealParam();
  const [data, setData] = useState<{ id: string; d: Debrief | null } | null>(null);
  const [open, setOpen] = useState(false);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      fetchDebrief(positionId, reveal)
        .then((d) => alive && setData({ id: positionId, d }))
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [positionId, reveal]),
  );
  const events = data && data.id === positionId ? (data.d?.events ?? []) : [];
  if (events.length < 2) return null;
  const count = events.length === 1 ? s("story.countOne") : s("story.count", { n: events.length });
  return (
    <View testID="story-disclosure" style={{ borderTopWidth: 1, borderTopColor: C.sand }}>
      <PressableScale
        testID="story-toggle"
        scaleTo={0.98}
        haptic="selection"
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${s("story.title")}, ${count}`}
        accessibilityHint={s("story.showHint")}
        style={(st) => [{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: space[3] } as ViewStyle, ring(st.focused)]}
      >
        <Icon name="history" size={16} color={C.inkSoft} />
        <T step="small" weight="medium" style={{ flex: 1 }}>
          {s("story.title")}
          <T step="small" weight="regular" tone={C.inkSoft} figures>{` · ${count}`}</T>
        </T>
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <Icon name="chevron-right" size={16} color={C.inkSoft} />
        </View>
      </PressableScale>
      {open && (
        <View style={{ paddingBottom: space[3] }}>
          <PositionStory events={events} hideResults={hidden || !!data?.d?.hidden} testID="market-story" />
        </View>
      )}
    </View>
  );
}
