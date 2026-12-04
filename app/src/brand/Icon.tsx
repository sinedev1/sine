/**
 * The 18 sine icons (plus two app-only ones) on a 24 grid: 2.25 stroke, round caps and joins, no fill
 * except the small dots. Geometry copied from brand/icons/*.svg.
 * Icons are decorative: label the control that holds them, not the icon.
 */
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { color as C } from "../theme/tokens";

export const ICON_NAMES = [
  "account",
  "agent",
  "arrow-down",
  "arrow-left",
  "arrow-right",
  "arrow-up",
  "check",
  "close",
  "crest",
  "delete",
  "info",
  "menu",
  "minus",
  "plus",
  "search",
  "settings",
  "swap",
  "trough",
  "wallet",
  "wave",
] as const;
export type IconName = (typeof ICON_NAMES)[number];

type Shape =
  | { p: string }
  | { c: [number, number, number]; dot?: boolean }
  | { r: [number, number, number, number, number] };

const ICONS: Record<IconName, Shape[]> = {
  account: [{ c: [12, 8.5, 3.75] }, { p: "M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5" }],
  // app-only: a note bubble with a small wave (the agent tab), and the number pad's delete key
  agent: [
    { p: "M5.5 4.5h13a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H11l-4.5 3.5V17h-1a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z" },
    { p: "M7.5 11c1.1-1.5 2.2-1.5 3 0s1.9 1.5 3 0 1.9-1.5 3 0" },
  ],
  "arrow-down": [{ p: "M12 4.5v15M6 13.5l6 6 6-6" }],
  "arrow-left": [{ p: "M19.5 12h-15M10.5 6l-6 6 6 6" }],
  "arrow-right": [{ p: "M4.5 12h15M13.5 6l6 6-6 6" }],
  "arrow-up": [{ p: "M12 19.5v-15M6 10.5l6-6 6 6" }],
  check: [{ p: "M5 12.5l4.5 4.5L19 7.5" }],
  close: [{ p: "M6.5 6.5l11 11M17.5 6.5l-11 11" }],
  crest: [
    {
      p: "M2.5 18C4.08 15.91 5.67 13.82 7.25 12.34C8.83 10.86 10.42 10 12 10C13.58 10 15.17 10.86 16.75 12.34C18.33 13.82 19.92 15.91 21.5 18",
    },
    { c: [12, 5.25, 2.1], dot: true },
  ],
  delete: [{ p: "M9 5.5h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9L3.5 12z" }, { p: "M12.5 9.5l5 5M17.5 9.5l-5 5" }],
  info: [{ c: [12, 12, 8.5] }, { p: "M12 11v5.5" }, { c: [12, 7.75, 1.4], dot: true }],
  menu: [{ p: "M4.5 9h15M4.5 15h15" }],
  minus: [{ p: "M5 12h14" }],
  plus: [{ p: "M12 5v14M5 12h14" }],
  search: [{ c: [10.5, 10.5, 6] }, { p: "M15 15l4.5 4.5" }],
  settings: [{ p: "M4 7.5h3M12 7.5h8M4 16.5h9M18 16.5h2" }, { c: [9.5, 7.5, 2.5] }, { c: [15.5, 16.5, 2.5] }],
  swap: [{ p: "M8 19.5v-15M4 8.5l4-4 4 4M16 4.5v15M12 15.5l4 4 4-4" }],
  trough: [
    {
      p: "M2.5 6C4.08 8.09 5.67 10.18 7.25 11.66C8.83 13.14 10.42 14 12 14C13.58 14 15.17 13.14 16.75 11.66C18.33 10.18 19.92 8.09 21.5 6",
    },
    { c: [12, 18.75, 2.1], dot: true },
  ],
  wallet: [{ r: [3.5, 6, 17, 13, 3.5] }, { p: "M20.5 10.5h-4a2 2 0 0 0 0 4h4M6.5 6l8.5-2.5 1 2.5" }],
  wave: [
    {
      p: "M3 12C3.75 10.69 4.5 9.39 5.25 8.46C6 7.54 6.75 7 7.5 7C8.25 7 9 7.54 9.75 8.46C10.5 9.39 11.25 10.69 12 12C12.75 13.31 13.5 14.61 14.25 15.54C15 16.46 15.75 17 16.5 17C17.25 17 18 16.46 18.75 15.54C19.5 14.61 20.25 13.31 21 12",
    },
  ],
};

export function Icon({ name, size = 20, color = C.ink }: { name: IconName; size?: number; color?: string }) {
  const stroke = { stroke: color, strokeWidth: 2.25, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none">
      {ICONS[name].map((s, i) => {
        if ("p" in s) return <Path key={i} d={s.p} {...stroke} />;
        if ("r" in s) {
          const [x, y, w, h, rx] = s.r;
          return <Rect key={i} x={x} y={y} width={w} height={h} rx={rx} {...stroke} />;
        }
        const [cx, cy, r] = s.c;
        return s.dot ? (
          <Circle key={i} cx={cx} cy={cy} r={r} fill={color} />
        ) : (
          <Circle key={i} cx={cx} cy={cy} r={r} {...stroke} />
        );
      })}
    </Svg>
  );
}
