/**
 * Coin logos for the markets. In order: the clean SVG marks drawn here for a
 * few coins, the image URL the market payload carries (when it does), the
 * letter discs from the brand (MarketGlyph), and for any other symbol a
 * generated disc: its initials on a colour picked from the theme by the symbol.
 */
import { memo, useId, useState } from "react";
import { Image, Text, View } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop } from "react-native-svg";
import { knownImage } from "../lib/markets";
import { color as C, font } from "../theme/tokens";
import { hasGlyph, MarketGlyph } from "./MarketGlyph";

const SOL_BARS = [
  "M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 237.9z",
  "M64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8z",
  "M333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1L333.1 120.1z",
];
// 397.7 by 311.7 scaled to 34 wide, centred in the 64 disc
const SOL_SCALE = 34 / 397.7;
const SOL_T = `translate(${(64 - 397.7 * SOL_SCALE) / 2} ${(64 - 311.7 * SOL_SCALE) / 2}) scale(${SOL_SCALE})`;

function Sol({ size }: { size: number }) {
  // one gradient id per instance: on web a duplicate id can resolve to a hidden screen's copy and draw nothing
  const id = `sol-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Defs>
        <LinearGradient id={id} x1="397" y1="0" x2="0" y2="311" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#00FFA3" />
          <Stop offset="1" stopColor="#DC1FFF" />
        </LinearGradient>
      </Defs>
      <Circle cx={32} cy={32} r={32} fill="#121212" />
      <G transform={SOL_T}>
        {SOL_BARS.map((d) => (
          <Path key={d} d={d} fill={`url(#${id})`} />
        ))}
      </G>
    </Svg>
  );
}

function Btc({ size }: { size: number }) {
  // a B with the two strokes through it, tilted as Bitcoin's mark is
  const stroke = { stroke: "#FFFFFF", strokeWidth: 4.2, fill: "none", strokeLinejoin: "round" as const };
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Circle cx={32} cy={32} r={32} fill="#F7931A" />
      <G transform="rotate(14 32 32)">
        <Path d="M21 18V46M21 18H32A6.5 6.5 0 0 1 32 31H21M21 31H34A7.5 7.5 0 0 1 34 46H21" {...stroke} />
        <Path d="M26 12.5V18M32 12.5V18M26 46V51.5M32 46V51.5" {...stroke} strokeLinecap="butt" />
      </G>
    </Svg>
  );
}

function Eth({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Circle cx={32} cy={32} r={32} fill="#627EEA" />
      <Path d="M32 9L19 33.2L32 40.6Z" fill="#FFFFFF" />
      <Path d="M32 9L45 33.2L32 40.6Z" fill="#FFFFFF" fillOpacity={0.6} />
      <Path d="M19 33.2L32 27.2L45 33.2L32 40.6Z" fill="#FFFFFF" fillOpacity={0.2} />
      <Path d="M19 35.8L32 54.5V43.2Z" fill="#FFFFFF" />
      <Path d="M45 35.8L32 54.5V43.2Z" fill="#FFFFFF" fillOpacity={0.6} />
    </Svg>
  );
}

const MARKS: Record<string, (p: { size: number }) => React.JSX.Element> = { SOL: Sol, BTC: Btc, ETH: Eth };

// theme colours for generated discs, each with the ink that reads on it
const DISCS: { bg: string; fg: string }[] = [
  { bg: C.hero, fg: C.paper },
  { bg: C.crest, fg: C.paper },
  { bg: C.plum, fg: C.paper },
  { bg: C.saffron, fg: C.ink },
  { bg: C.lilac, fg: C.ink },
  { bg: C.sky, fg: C.ink },
  { bg: C.rose, fg: C.ink },
  { bg: C.clay, fg: C.ink },
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** A disc with the symbol's initials, the colour fixed by the symbol. */
function InitialsDisc({ symbol, size }: { symbol: string; size: number }) {
  const sym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "") || "?";
  const letters = sym.slice(0, sym.length <= 3 ? sym.length : 2);
  const d = DISCS[hash(sym) % DISCS.length];
  const fs = size * (letters.length === 1 ? 0.46 : letters.length === 2 ? 0.38 : 0.3);
  return (
    <View
      accessible={false}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: d.bg, alignItems: "center", justifyContent: "center" }}
    >
      <Text allowFontScaling={false} numberOfLines={1} style={{ color: d.fg, fontFamily: font.semibold, fontSize: fs, lineHeight: Math.round(fs * 1.15), letterSpacing: -0.02 * fs }}>
        {letters}
      </Text>
    </View>
  );
}

function Drawn({ symbol, size }: { symbol: string; size: number }) {
  const up = symbol.toUpperCase();
  if (hasGlyph(up)) return <MarketGlyph symbol={up} size={size} />;
  return <InitialsDisc symbol={up} size={size} />;
}

/** A remote logo; falls back to the drawn mark if it fails to load. */
function Remote({ uri, symbol, size }: { uri: string; symbol: string; size: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Drawn symbol={symbol} size={size} />;
  return (
    <Image
      source={{ uri }}
      onError={() => setFailed(true)}
      accessible={false}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.sand }}
    />
  );
}

export const TokenIcon = memo(function TokenIcon({ symbol, size = 32, image }: { symbol: string; size?: number; image?: string | null }) {
  const Mark = MARKS[symbol.toUpperCase()];
  if (Mark) return <Mark size={size} />;
  const uri = image ?? knownImage(symbol);
  return uri ? <Remote key={uri} uri={uri} symbol={symbol} size={size} /> : <Drawn symbol={symbol} size={size} />;
});
