/**
 * A position's story as a simple vertical timeline: for each event its time,
 * what happened and one line of detail, joined by a quiet line down the left.
 * The opening and the close are filled indigo dots; anything in between is a
 * hollow one. Plain props (the events and whether results are hidden), so the
 * closed-trade screen, the market screen and a later replay screen share it.
 *
 *   ●  Dec 4, 3:12 PM
 *   │  Opened Long 10×
 *   │  At $142.10
 *   ○  Dec 4, 9:40 PM
 *   │  Liquidation alert
 *   ●  Dec 5, 9:36 AM
 *      Closed
 */
import { View } from "react-native";
import { eventTimeText, RESULT_KINDS, type StoryEvent } from "../api/debrief";
import { color as C, space } from "../theme/tokens";
import { T } from "./primitives";

const DOT = 10;

export function PositionStory({
  events,
  hideResults = false,
  now,
  testID = "position-story",
}: {
  events: StoryEvent[];
  /** the trader hides P&L: details that may state a result (a reduce, the close) are left out */
  hideResults?: boolean;
  now?: number;
  testID?: string;
}) {
  if (events.length === 0) return null;
  return (
    <View testID={testID} accessibilityRole="list">
      {events.map((e, i) => {
        const last = i === events.length - 1;
        const when = eventTimeText(e.at, now);
        const detail = hideResults && RESULT_KINDS.includes(e.kind) ? null : e.detail;
        const ends = e.kind === "opened" || e.kind === "closed";
        return (
          <View key={`${e.at}-${i}`} style={{ flexDirection: "row", gap: space[3] }} accessible accessibilityLabel={[when, e.title, detail].filter(Boolean).join(", ")}>
            {/* the rail: a dot at the event's time, a line on to the next */}
            <View style={{ width: DOT, alignItems: "center" }}>
              <View
                style={{
                  marginTop: 5,
                  width: DOT,
                  height: DOT,
                  borderRadius: DOT,
                  backgroundColor: ends ? C.hero : C.paper,
                  borderWidth: 2,
                  borderColor: ends ? C.hero : C.stone,
                }}
              />
              {!last && <View style={{ flex: 1, width: 2, marginTop: 2, backgroundColor: C.sand }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2, paddingBottom: last ? 0 : space[4] }}>
              <T step="label" weight="regular" tone={C.inkSoft} figures>
                {when}
              </T>
              <T step="small" weight="medium">
                {e.title}
              </T>
              {detail ? (
                <T step="small" tone={C.inkSoft} figures>
                  {detail}
                </T>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
