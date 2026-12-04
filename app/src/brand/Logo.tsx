/**
 * The sine mark and lockup. The mark comes from markPaths() in wave.ts (never redrawn);
 * the wordmark from the brand's outlined glyphs. Layout follows brand/scripts/generate.mjs:
 * mark diameter 1.5 x-heights, centred on the x-height, 0.5 x-height gap.
 */
import { useMemo } from "react";
import Svg, { G, Path } from "react-native-svg";
import { markPaths, n } from "./wave";
import { WORDMARK } from "./glyphData";
import { color as C } from "../theme/tokens";

const MARK = markPaths(200);
const TRACK = -14; // font units between letters, as the brand sets it
const FS = 0.2; // font units to px at the lockup's native size

function setWord() {
  let x = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const parts: { d: string; x: number }[] = [];
  const letters = ["s", "i", "n", "e"] as const;
  letters.forEach((ch, i) => {
    const g = WORDMARK.glyphs[ch];
    parts.push({ d: g.d, x });
    const [x0, y0, x1, y1] = g.bounds;
    minX = Math.min(minX, x + x0);
    maxX = Math.max(maxX, x + x1);
    minY = Math.min(minY, y0);
    maxY = Math.max(maxY, y1);
    x += g.advance + (i < letters.length - 1 ? TRACK : 0);
  });
  return { parts, minX, maxX, minY, maxY };
}
const WORD = setWord();

const LOCKUP = (() => {
  const xh = WORDMARK.xHeight * FS;
  const D = xh * 1.5;
  const gap = xh * 0.5;
  const baseline = WORD.maxY * FS;
  const markTop = baseline - xh / 2 - D / 2;
  const top = Math.min(0, markTop);
  const bottom = Math.max(baseline - WORD.minY * FS, markTop + D);
  return {
    width: D + gap + (WORD.maxX - WORD.minX) * FS,
    height: bottom - top,
    mark: `translate(0 ${n(markTop - top)}) scale(${n(D / 200)})`,
    word: `translate(${n(D + gap - WORD.minX * FS)} ${n(baseline - top)}) scale(${FS} ${-FS})`,
  };
})();

export type LogoTone = "hero" | "paper" | "ink";
const TONES: Record<LogoTone, { mark: string; word: string }> = {
  hero: { mark: C.hero, word: C.ink },
  paper: { mark: C.paper, word: C.paper },
  ink: { mark: C.ink, word: C.ink },
};

/** The disc cut by one true period of sine. `phase` rolls the wave (0 is the logo). */
export function Mark({ size = 32, color = C.hero, phase = 0 }: { size?: number; color?: string; phase?: number }) {
  const p = useMemo(() => (phase === 0 ? MARK : markPaths(200, phase)), [phase]);
  return (
    <Svg width={size} height={size} viewBox="0 0 200 200" accessible={false}>
      <Path d={p.crest} fill={color} />
      <Path d={p.trough} fill={color} />
    </Svg>
  );
}

/** Mark and wordmark. Height in points; width follows. */
export function Lockup({ height = 30, tone = "hero" }: { height?: number; tone?: LogoTone }) {
  const t = TONES[tone];
  const width = (height * LOCKUP.width) / LOCKUP.height;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${n(LOCKUP.width)} ${n(LOCKUP.height)}`} accessible={false}>
      <G transform={LOCKUP.mark}>
        <Path d={MARK.crest} fill={t.mark} />
        <Path d={MARK.trough} fill={t.mark} />
      </G>
      <G transform={LOCKUP.word} fill={t.word}>
        {WORD.parts.map((p, i) => (
          <Path key={i} transform={`translate(${n(p.x)} 0)`} d={p.d} />
        ))}
      </G>
    </Svg>
  );
}
