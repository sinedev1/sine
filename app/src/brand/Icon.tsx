/**
 * sine's icons, drawn by Lucide (lucide-react-native, on react-native-svg, so it
 * runs in Expo Go). One consistent 24 grid, round caps and joins, 2px stroke.
 * Callers use sine's own names; this file maps each to a Lucide glyph, so the
 * set can change here without touching a screen.
 * Each glyph is imported on its own path: Metro does not tree-shake, and the
 * package root would bundle every Lucide icon.
 * Icons are decorative: label the control that holds them, not the icon.
 */
import type { ComponentType } from "react";
import Activity from "lucide-react-native/icons/activity";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowDownUp from "lucide-react-native/icons/arrow-down-up";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Bell from "lucide-react-native/icons/bell";
import ChartCandlestick from "lucide-react-native/icons/chart-candlestick";
import ChartLine from "lucide-react-native/icons/chart-line";
import Check from "lucide-react-native/icons/check";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronsRight from "lucide-react-native/icons/chevrons-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleUserRound from "lucide-react-native/icons/circle-user-round";
import Delete from "lucide-react-native/icons/delete";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Gauge from "lucide-react-native/icons/gauge";
import History from "lucide-react-native/icons/history";
import Info from "lucide-react-native/icons/info";
import Menu from "lucide-react-native/icons/menu";
import Minus from "lucide-react-native/icons/minus";
import NotebookPen from "lucide-react-native/icons/notebook-pen";
import Plus from "lucide-react-native/icons/plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Search from "lucide-react-native/icons/search";
import Send from "lucide-react-native/icons/send";
import Settings from "lucide-react-native/icons/settings";
import Sparkle from "lucide-react-native/icons/sparkle";
import Sparkles from "lucide-react-native/icons/sparkles";
import TrendingDown from "lucide-react-native/icons/trending-down";
import TrendingUp from "lucide-react-native/icons/trending-up";
import Wallet from "lucide-react-native/icons/wallet";
import X from "lucide-react-native/icons/x";
import { color as C } from "../theme/tokens";

type Glyph = ComponentType<{ size?: number; color?: string; strokeWidth?: number; pointerEvents?: "none" }>;

const GLYPHS = {
  account: CircleUserRound,
  /** the agent tab and anything the agent says: an AI sparkle */
  agent: Sparkles,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  bell: Bell,
  check: Check,
  "check-circle": CircleCheck,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  /** back to the newest candle */
  "chevrons-right": ChevronsRight,
  /** the chart drawn as candles */
  candles: ChartCandlestick,
  /** the chart drawn as a line */
  "line-chart": ChartLine,
  close: X,
  /** old name for long, kept for callers */
  crest: TrendingUp,
  delete: Delete,
  eye: Eye,
  "eye-off": EyeOff,
  history: History,
  info: Info,
  leverage: Gauge,
  long: TrendingUp,
  markets: ChartCandlestick,
  menu: Menu,
  minus: Minus,
  /** the trader's plan for a position */
  plan: NotebookPen,
  plus: Plus,
  refresh: RefreshCw,
  search: Search,
  send: Send,
  settings: Settings,
  short: TrendingDown,
  sparkle: Sparkle,
  sparkles: Sparkles,
  swap: ArrowDownUp,
  /** old name for short, kept for callers */
  trough: TrendingDown,
  wallet: Wallet,
  /** a price line */
  wave: Activity,
} satisfies Record<string, Glyph>;

export type IconName = keyof typeof GLYPHS;
export const ICON_NAMES = Object.keys(GLYPHS) as IconName[];

export function Icon({ name, size = 20, color = C.ink, strokeWidth = 2 }: { name: IconName; size?: number; color?: string; strokeWidth?: number }) {
  const G: Glyph = GLYPHS[name];
  return <G size={size} color={color} strokeWidth={strokeWidth} pointerEvents="none" />;
}
