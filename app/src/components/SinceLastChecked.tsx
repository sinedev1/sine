/**
 * "Since you last checked", inside the position summary on the market screen.
 *
 * - First look (no `since`), no answer, or the endpoint missing: nothing.
 * - Nothing material changed: one quiet line, "Nothing significant has
 *   changed since you checked 3 hours ago."
 * - Something changed: the rows the backend picked (each label with before
 *   and after; the after value in the profit tone when better, the loss tone
 *   when worse, ink when flat), then its summary sentence. P&L rows read
 *   "Hidden" while the trader hides P&L, and the summary (which may state P&L)
 *   is left out then.
 *
 * The backend formats every figure; nothing is computed here.
 *
 * usePositionChanges: GET /positions/:id/changes each time the screen gains
 * focus; POST /positions/:id/seen when it loses focus or unmounts (never on
 * open, or the card would read "nothing changed" at once), and only when the
 * GET answered (so a backend without the endpoint is not called again).
 */
import { useCallback, useState } from "react";
import { View } from "react-native";
import { useFocusEffect } from "expo-router";
import { Icon } from "../brand/Icon";
import { fetchChanges, markSeen, timeAgo, type ChangeRow, type PositionChanges } from "../api/positionChanges";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { T } from "./primitives";

export function usePositionChanges(id: string | null): PositionChanges | null {
  const [state, setState] = useState<{ id: string; data: PositionChanges | null } | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!id) return;
      let alive = true;
      let answered = false;
      fetchChanges(id)
        .then((data) => {
          if (!alive) return;
          answered = data !== null;
          setState({ id, data });
        })
        .catch(() => {});
      return () => {
        alive = false;
        if (answered) markSeen(id);
      };
    }, [id]),
  );
  return state && state.id === id ? state.data : null;
}

const TONE: Record<ChangeRow["direction"], string> = { better: C.crest, worse: C.trough, flat: C.ink };

export function SinceLastChecked({ data, hidden, now }: { data: PositionChanges | null; hidden: boolean; now: number }) {
  if (!data || !data.since) return null;
  const ago = timeAgo(data.since, now);
  if (!ago) return null;
  const hiddenLabel = s("hide.hiddenLabel");
  const pnlHidden = hidden && data.rows.some((r) => r.pnl);
  const summary = pnlHidden ? "" : data.summary;
  if (!data.changed || (data.rows.length === 0 && !summary)) {
    // a look within the last ten minutes: saying "nothing changed" would only be noise
    if (now - Date.parse(data.since) < 10 * 60_000) return null;
    return (
      <View testID="since-quiet" style={{ borderTopWidth: 1, borderTopColor: C.sand, paddingTop: space[2] }}>
        <T step="small" tone={C.inkSoft}>
          {s("since.quiet", { ago })}
        </T>
      </View>
    );
  }
  return (
    <View testID="since-changed" style={{ borderTopWidth: 1, borderTopColor: C.sand, paddingTop: space[2], gap: space[1] }}>
      <T step="label" weight="regular" tone={C.inkSoft}>
        {s("since.title", { ago })}
      </T>
      {data.rows.map((r) => {
        const hide = hidden && r.pnl;
        const before = hide ? hiddenLabel : r.before;
        const after = hide ? hiddenLabel : r.after;
        return (
          <View
            key={r.key}
            accessible
            accessibilityLabel={hide ? `${r.label}: ${hiddenLabel}` : s("since.rowLabel", { label: r.label, before, after })}
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3], minHeight: 24 }}
          >
            <T step="small" tone={C.inkSoft} style={{ flexShrink: 1 }}>
              {r.label}
            </T>
            {hide ? (
              <T step="small" weight="medium" figures>
                {hiddenLabel}
              </T>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], flexShrink: 0 }}>
                <T step="small" tone={C.inkSoft} figures>
                  {before}
                </T>
                <Icon name="arrow-right" size={12} color={C.inkSoft} />
                <T step="small" weight="medium" tone={TONE[r.direction]} figures>
                  {after}
                </T>
              </View>
            )}
          </View>
        );
      })}
      {!!summary && (
        <T step="small" figures style={{ marginTop: space[1] }}>
          {summary}
        </T>
      )}
    </View>
  );
}
