/**
 * A trade's replay on the closed-trade screen: the price over the life of the
 * position as candles (no gestures), drawn like the market chart's, the moments that mattered as
 * dashed verticals with a dot at their price and a word along the top
 * (Entry, Added, Reduced, Exit), the trader's levels as labelled horizontals
 * (a far level, such as liquidation, pinned to the edge it lies beyond), one
 * sentence, and the backend's facts as rows.
 *
 * Geometry comes from api/replay.ts (replayScale, markerLabels), the time
 * labels and the level tags' layout from lib/chartView.ts, so it reads like
 * the market chart. Nothing renders until the replay is there; with no replay
 * (the route not deployed, a failure, no price path) nothing renders at all.
 */
import { useState } from "react";
import { View } from "react-native";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { candlePaths, markerLabels, markerWord, replayScale, type Replay } from "../api/replay";
import { layoutLabels, tagWidth, timeTicks } from "../lib/chartView";
import { priceText } from "../lib/format";
import { t as s } from "../strings";
import { color as C, font, space, svgTnum } from "../theme/tokens";
import { HiddenValue, ListLabel } from "./controls";
import { T } from "./primitives";
import { Card } from "./surface";

const H = 196;
/** the row of marker words above the plot */
const TOP = 22;
/** the time labels under it */
const BOTTOM = 22;
const TAG_H = 18;

const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const lineTone = (label: string) => (/liquidat/i.test(label) ? C.trough : /entry/i.test(label) ? C.ink : C.hero);

function Chart({ r }: { r: Replay }) {
  const [W, setW] = useState(0);
  const plotH = H - TOP - BOTTOM;
  const sc = W > 0 ? replayScale(r, W, plotH) : null;
  const words = { opened: s("replay.entry"), added: s("replay.added"), reduced: s("replay.reduced"), closed: s("replay.exit") };
  const spoken = s("replay.spoken", { market: r.market, from: day(r.candles[0].t), to: day(r.candles[r.candles.length - 1].t) });

  let body = null;
  if (sc) {
    const y = (p: number) => TOP + sc.y(p);
    // the levels: on the plot where they are near, else a tag at the edge they lie beyond
    const levels = r.lines.map((l) => {
      const inside = sc.inside(l.price);
      const above = l.price > sc.hi;
      const text = `${l.label} ${priceText(r.market, l.price)}${inside ? "" : above ? " ↑" : " ↓"}`;
      return { ...l, inside, text, w: tagWidth(text) - 6, want: inside ? y(l.price) : above ? TOP + TAG_H / 2 : TOP + plotH - TAG_H / 2 };
    });
    const tagYs = layoutLabels(
      levels.map((l, i) => ({ id: String(i), y: l.want, h: TAG_H, priority: /liquidat/i.test(l.label) ? 3 : /entry/i.test(l.label) ? 2 : 1 })),
      TOP,
      TOP + plotH,
      3,
    );
    const marks = r.markers.filter((m) => m.at >= sc.left && m.at <= sc.right);
    const markWords = marks.map((m) => markerWord(m, words));
    const markX = marks.map((m) => sc.x(m.at));
    const markLeft = markerLabels(
      marks.map((m, i) => ({ x: markX[i], w: markWords[i].length * 6.2 + 2, ends: m.kind === "opened" || m.kind === "closed" })),
      W,
    );
    const cp = candlePaths(r, { x: sc.x, y });
    const ticks = timeTicks(sc.left, sc.right, W, 72).filter((k) => sc.x(k.t) > 16 && sc.x(k.t) < W - 16);
    body = (
      <Svg width={W} height={H}>
        {/* the levels behind the price */}
        {levels.map((l, i) =>
          l.inside ? <Line key={`l${i}`} x1={0} x2={W} y1={y(l.price)} y2={y(l.price)} stroke={lineTone(l.label)} strokeWidth={1} strokeDasharray="6 4" opacity={0.7} /> : null,
        )}
        {/* the moments */}
        {marks.map((m, i) => (
          <Line key={`m${i}`} x1={markX[i]} x2={markX[i]} y1={TOP - 4} y2={TOP + plotH} stroke={C.stone} strokeWidth={1} strokeDasharray="3 3" />
        ))}
        <Path d={cp.upWick || "M0 0"} stroke={C.crest} strokeWidth={1.25} strokeLinecap="round" fill="none" />
        <Path d={cp.downWick || "M0 0"} stroke={C.trough} strokeWidth={1.25} strokeLinecap="round" fill="none" />
        <Path d={cp.upBody || "M0 0"} fill={C.crest} />
        <Path d={cp.downBody || "M0 0"} fill={C.trough} />
        {marks.map((m, i) =>
          m.price !== null && sc.inside(m.price) ? (
            <Circle key={`d${i}`} cx={markX[i]} cy={y(m.price)} r={4} fill={m.kind === "opened" || m.kind === "closed" ? C.hero : C.shell} stroke={C.hero} strokeWidth={2} />
          ) : null,
        )}
        {marks.map((m, i) =>
          markLeft[i] === null ? null : (
            <SvgText key={`w${i}`} x={markLeft[i]!} y={13} fontSize={11} fontFamily={font.medium} fill={C.inkSoft}>
              {markWords[i]}
            </SvgText>
          ),
        )}
        {/* the level tags, right-aligned, on a shell ground so the path never runs through the words */}
        {levels.map((l, i) =>
          tagYs[i] === null ? null : (
            <G key={`t${i}`}>
              <Rect x={W - l.w - 2} y={tagYs[i]! - TAG_H / 2} width={l.w} height={TAG_H} rx={TAG_H / 2} fill={C.shell} opacity={0.92} />
              <SvgText x={W - l.w / 2 - 2} y={tagYs[i]! + 4} fontSize={11} fontFamily={font.medium} fill={lineTone(l.label)} textAnchor="middle" {...svgTnum}>
                {l.text}
              </SvgText>
            </G>
          ),
        )}
        {ticks.map((k) => (
          <SvgText key={`k${k.t}`} x={sc.x(k.t)} y={H - 6} fontSize={11} fontFamily={font.regular} fill={C.inkSoft} textAnchor="middle" {...svgTnum}>
            {k.label}
          </SvgText>
        ))}
      </Svg>
    );
  }
  return (
    <View testID="replay-chart" accessible accessibilityRole="image" accessibilityLabel={spoken} style={{ height: H }} onLayout={(e) => setW(Math.floor(e.nativeEvent.layout.width))}>
      {body}
    </View>
  );
}

export function TradeReplay({ replay, hidePnl }: { replay: Replay | null | undefined; hidePnl: boolean }) {
  if (!replay) return null;
  return (
    <View testID="trade-replay">
      <ListLabel label={s("replay.title")} />
      <Card>
        <View style={{ paddingTop: space[3], paddingBottom: space[3], gap: space[2] }}>
          <Chart r={replay} />
          <T step="small" tone={C.inkSoft}>
            {s("replay.line")}
          </T>
        </View>
        {replay.facts.map((f, i) => {
          const hidden = f.pnl && hidePnl;
          return (
            <View
              key={`${f.label}-${i}`}
              testID="replay-fact"
              accessible
              accessibilityLabel={`${f.label}: ${hidden ? s("hide.hiddenLabel") : f.value}`}
              style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space[4], minHeight: 44, paddingVertical: space[2], borderTopWidth: 1, borderTopColor: C.sand }}
            >
              <T step="small" tone={C.inkSoft} style={{ flexShrink: 0, maxWidth: "50%" }}>
                {f.label}
              </T>
              {hidden ? (
                <HiddenValue step="small" compact />
              ) : (
                <T step="small" weight="medium" figures style={{ flex: 1, textAlign: "right" }}>
                  {f.value}
                </T>
              )}
            </View>
          );
        })}
      </Card>
    </View>
  );
}
