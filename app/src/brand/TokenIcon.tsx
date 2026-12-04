/**
 * Coin logos for the markets: small, clean SVG marks for SOL, BTC and ETH,
 * drawn here because the markets API (CoinGecko based) returns no image URL.
 * Any other symbol falls back to the flat letter disc (MarketGlyph).
 */
import { memo, useId } from "react";
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop } from "react-native-svg";
import { MarketGlyph } from "./MarketGlyph";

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

export const TokenIcon = memo(function TokenIcon({ symbol, size = 32 }: { symbol: string; size?: number }) {
  const Mark = MARKS[symbol.toUpperCase()];
  return Mark ? <Mark size={size} /> : <MarketGlyph symbol={symbol} size={size} />;
});
