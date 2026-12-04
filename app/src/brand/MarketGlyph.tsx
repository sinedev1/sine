/** Flat market discs with one letter. Not the official coin logos. */
import Svg, { Circle, Path } from "react-native-svg";
import { MARKET_GLYPHS } from "./glyphData";
import { color as C } from "../theme/tokens";

export type GlyphId = keyof typeof MARKET_GLYPHS;
export const GLYPH_IDS = Object.keys(MARKET_GLYPHS) as GlyphId[];
export const hasGlyph = (s: string): s is GlyphId => s in MARKET_GLYPHS;

export function MarketGlyph({ symbol, size = 32 }: { symbol: string; size?: number }) {
  if (!hasGlyph(symbol)) {
    // a market sine has no accent for yet: a stone disc, no letter guessed
    return (
      <Svg width={size} height={size} viewBox="0 0 64 64" accessible={false}>
        <Circle cx={32} cy={32} r={32} fill={C.stone} />
      </Svg>
    );
  }
  const g = MARKET_GLYPHS[symbol];
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" accessible={false}>
      <Circle cx={32} cy={32} r={32} fill={g.disc} />
      <Path fill={g.letterFill} transform={`translate(${g.tx} ${g.ty}) scale(${g.sx} ${g.sy})`} d={g.d} />
    </Svg>
  );
}
