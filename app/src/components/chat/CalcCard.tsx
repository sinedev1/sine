/**
 * A calculator's answer as a small quiet table in the thread: a title, the
 * column heads, one row per case (label left, figures right, tabular
 * numerals), the note with the assumptions and the time the figures were
 * read. Everything is worked out and formatted by the backend's code; this
 * only lays it out.
 *
 * A figure is never cut. Each column is as wide as its widest figure
 * (measured as it lays out); heads and labels wrap instead. When the figures
 * alone are wider than the card, each row is laid out on its own instead: the
 * label, then each figure under its head, side by side and wrapping.
 *
 * Rows marked as profit or loss are left out while the trader hides P&L (the
 * note says so). A "warn" row (beyond liquidation, say) carries a small mark
 * and the loss colour; a "notice" row is set heavier, never in colour alone.
 */
import { useState } from "react";
import { View } from "react-native";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import type { CalcResult, CalcRow } from "../../api/chatContent";
import { clockTime } from "../../api/chatThread";
import { useHidden } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, elevation, radius, space } from "../../theme/tokens";
import { T } from "../primitives";

const CELL_GAP = space[3];
/** about the widest a character of a 12pt head gets: a head may wrap between words, never inside one */
const HEAD_CHAR = 7.2;
const longestWord = (x: string) => Math.ceil(Math.max(0, ...x.split(/\s+/).map((w) => w.length)) * HEAD_CHAR);

export function CalcCard({ c, testID }: { c: CalcResult; testID?: string }) {
  const hidden = useHidden();
  const rows = c.rows.filter((r) => !(r.pnl && hidden.pnl));
  const dropped = rows.length < c.rows.length;
  const width = rows[0]?.cells.length ?? c.rows[0]?.cells.length ?? 0;
  // the heads: one per cell, and the label column's when there is one more
  const labelHead = c.columns.length === width + 1 ? c.columns[0] : "";
  const heads = c.columns.length === width + 1 ? c.columns.slice(1) : c.columns;
  const at = clockTime(c.as_of);

  // each column as wide as its widest figure, measured as the figures lay out; widths only grow, so this settles
  const [cols, setCols] = useState<number[]>([]);
  const fit = (k: number, w: number) => setCols((cs) => (w > (cs[k] ?? 0) + 0.5 ? Object.assign([...cs], { [k]: Math.ceil(w) }) : cs));
  const [box, setBox] = useState(0);
  // a column is as wide as its widest figure, or its head's longest word
  const colW = (k: number) => Math.max(cols[k] ?? 0, longestWord(heads[k] ?? ""));
  const figsW = Array.from({ length: width }, (_, k) => colW(k)).reduce((a, w) => a + w, 0);
  // short labels ("10×", "−5%") need little room; longer ones wrap within this
  const labelMin = Math.max(rows.every((r) => r.label.length <= 6) ? 44 : 72, longestWord(labelHead));
  const fits = (gap: number, label: number) => figsW + width * gap + label <= box;
  const measured = box > 0 && cols.length >= width;
  // a little tight: closer columns and a narrower (wrapping) label column before giving up the table
  const tight = measured && !fits(CELL_GAP, labelMin);
  const gap = tight ? space[2] : CELL_GAP;
  const labelW = tight ? Math.min(labelMin, Math.max(56, longestWord(labelHead))) : labelMin;
  // the figures do not fit beside the labels even so: one row at a time
  const stacked = tight && !fits(space[2], labelW);

  const spoken = [
    at ? s("chat.factsLabel", { title: c.title, time: at }) : c.title,
    ...rows.map((r) => [r.label, ...r.cells.map((x, i) => (heads[i] ? `${heads[i]} ${x}` : x))].filter(Boolean).join(", ")),
    dropped ? s("chat.factsHidden") : null,
    c.note,
  ]
    .filter(Boolean)
    .join(". ");

  const weight = (r: CalcRow) => (r.tone === "notice" || r.tone === "warn" ? "semibold" : "medium");
  const tone = (r: CalcRow) => (r.tone === "warn" ? C.trough : C.ink);
  const label = (r: CalcRow) => (
    <View style={{ flex: stacked ? undefined : 1, minWidth: labelW, flexDirection: "row", alignItems: "flex-start", gap: space[1], paddingTop: 1 }}>
      {r.tone === "warn" && <TriangleAlert size={13} color={C.trough} strokeWidth={2.2} style={{ marginTop: 4 }} />}
      <T step="small" tone={C.inkSoft} figures style={{ flexShrink: 1 }}>
        {r.label}
      </T>
    </View>
  );

  const table = (
    <View>
      {heads.some(Boolean) && (
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap, paddingBottom: 4 }}>
          <T step="label" weight="regular" tone={C.inkSoft} style={{ flex: 1, minWidth: labelW }}>
            {labelHead}
          </T>
          {heads.map((h, k) => (
            // a head wraps within its column's width; only the figures set it
            <T key={k} step="label" weight="regular" tone={C.inkSoft} style={{ width: colW(k) || undefined, flexShrink: 0, textAlign: "right" }}>
              {h}
            </T>
          ))}
        </View>
      )}
      {rows.map((r, i) => (
        <View key={`${r.label}:${i}`} style={{ flexDirection: "row", alignItems: "flex-start", gap, paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.hairline }}>
          {label(r)}
          {r.cells.map((x, k) => (
            <View key={k} onLayout={(e) => fit(k, e.nativeEvent.layout.width)} style={{ minWidth: colW(k), flexShrink: 0, alignItems: "flex-end" }}>
              <T step="small" weight={weight(r)} figures tone={tone(r)} style={{ textAlign: "right" }}>
                {x}
              </T>
            </View>
          ))}
        </View>
      ))}
    </View>
  );

  const rowByRow = (
    <View>
      {rows.map((r, i) => (
        <View key={`${r.label}:${i}`} style={{ gap: 4, paddingVertical: space[2], borderTopWidth: 1, borderTopColor: C.hairline }}>
          {label(r)}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: CELL_GAP, rowGap: space[1] }}>
            {r.cells.map((x, k) =>
              x ? (
                // four figures sit two by two; fewer share one line when they fit
                <View key={k} style={{ flexGrow: 1, flexBasis: width === 4 ? "40%" : 0, minWidth: cols[k] ?? 0 }}>
                  {heads[k] ? (
                    <T step="label" weight="regular" tone={C.inkSoft}>
                      {heads[k]}
                    </T>
                  ) : null}
                  <T step="small" weight={weight(r)} figures tone={tone(r)}>
                    {x}
                  </T>
                </View>
              ) : null,
            )}
          </View>
        </View>
      ))}
    </View>
  );

  return (
    <View
      testID={testID ?? `chat-card-calc-${c.kind}`}
      accessible
      accessibilityLabel={spoken}
      style={{ borderRadius: radius.lg, backgroundColor: C.shell, paddingVertical: space[3], paddingHorizontal: space[4], gap: space[2], ...elevation.raised }}
    >
      <T step="small" weight="semibold">
        {c.title}
      </T>
      {rows.length > 0 && <View onLayout={(e) => setBox(e.nativeEvent.layout.width)}>{stacked ? rowByRow : table}</View>}
      {(c.note || dropped || at) && (
        <View style={{ gap: 2 }}>
          {(c.note || dropped) && (
            <T step="label" weight="regular" tone={C.inkSoft}>
              {[dropped ? s("chat.factsHidden") : null, c.note].filter(Boolean).join(" · ")}
            </T>
          )}
          {at ? (
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {s("chat.asOf", { time: at })}
            </T>
          ) : null}
        </View>
      )}
    </View>
  );
}
