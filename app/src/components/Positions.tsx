/**
 * Small position pieces shared by the tabs and the market screen: the side
 * tag, a result with its arrow, a calm empty state, the open-position card
 * (one component, the same proportions on Markets and You) with its section
 * header, and the closed-position row.
 */
import { View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import type { Position } from "../api/types";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { pctFromPct, pnlText, sizeText } from "../lib/format";
import { direction, signedMoney, signedPct } from "../lib/homeView";
import { FlashBack, PressableScale } from "../lib/motion";
import type { Side } from "../lib/trading";
import { HiddenValue, ListRow } from "./controls";
import { Chevron, LinkButton, ring, T } from "./primitives";
import { Card } from "./surface";

export const toSide = (x: "long" | "short"): Side => (x === "long" ? "crest" : "trough");

/**
 * Direction and leverage: "Long 25×" with its trend icon. Direction is told by
 * the word and the icon in ink, never by teal or red: those mean profit and
 * loss, and a short is not a loss. The leverage is quieter.
 */
export function SideTag({ side, amplitude, step = "small" }: { side: Side; amplitude: number; step?: "small" | "body" }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Icon name={side === "crest" ? "long" : "short"} size={step === "body" ? 20 : 16} color={C.ink} />
      <T step={step} weight="medium" figures numberOfLines={1}>
        {side === "crest" ? s("pos.onCrest") : s("pos.inTrough")}{" "}
        <T step={step} tone={C.inkSoft} figures>
          {amplitude}×
        </T>
      </T>
    </View>
  );
}

/** A result: arrow and "Up $12.40", or the calm hidden state. When it changes, a soft teal or red wash behind it settles away (FlashBack). */
export function Pnl({ value, big, hidden }: { value: number | null; big?: boolean; hidden?: boolean }) {
  if (hidden) return <HiddenValue step={big ? "subtitle" : "body"} compact={!big} />;
  if (value === null)
    return (
      <T step={big ? "subtitle" : "small"} tone={C.inkSoft}>
        {s("pos.pnlUnknown")}
      </T>
    );
  const up = value >= 0;
  const tone = up ? C.crest : C.trough;
  return (
    <FlashBack value={value} style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Icon name={up ? "arrow-up" : "arrow-down"} size={big ? 22 : 16} color={tone} />
      <T step={big ? "subtitle" : "body"} weight="medium" tone={tone} figures numberOfLines={1}>
        {pnlText(value)}
      </T>
    </FlashBack>
  );
}

export function EmptyState({ line, action, onAction }: { line: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ paddingTop: space[6], paddingBottom: space[5], gap: space[2] }}>
      <T step="bodyL" tone={C.inkSoft}>
        {line}
      </T>
      {action && <LinkButton label={action} onPress={onAction} />}
    </View>
  );
}

/** Within this of liquidation a distance reads as a warning, when the settings have not loaded (the backend's default first note). */
export const LIQ_WARN_PCT = 15;

/** Where a row's divider starts inside the card: under the text, past the 40pt logo and the 12pt gap. */
const ROW_TEXT_INSET = 40 + space[3];

/**
 * An open position, the one card row used on Markets and You:
 *
 *   [logo]  SOL  ↗ Long 25×                 −$2.08
 *           17.32 SOL                  P&L · −5.1%   >
 *           2.3% from liquidation · $57.98
 *
 * Identity on the left; the result at the right as a signed amount (teal or
 * red by profit or loss only) over a small "P&L" label with the return on
 * margin when known; under both, on its own line and never cut, the distance
 * from liquidation with the liquidation price, in the warning tone only
 * within `warnPct`. Hiding the numbers hides the result, the return and the
 * size; the risk line always shows. `pnl`/`pnlPct` replace the position's own
 * unrealized figures (for a screen that shows another result).
 */
export function OpenRow({
  p,
  hidePnl,
  onPress,
  first,
  warnPct = LIQ_WARN_PCT,
  pnl,
  pnlPct,
  testID = "open-row",
}: {
  p: Position;
  hidePnl: boolean;
  onPress: () => void;
  first?: boolean;
  warnPct?: number;
  /** @deprecated the card has one size everywhere; ignored */
  roomy?: boolean;
  pnl?: number | null;
  pnlPct?: number | null;
  testID?: string;
}) {
  const dist = p.liquidation_distance_pct;
  const near = dist !== null && dist <= warnPct;
  const hide = hidePnl || p.hidden;
  const value = pnl !== undefined ? pnl : p.unrealized_pnl_usd;
  const roe = pnlPct !== undefined ? pnlPct : p.unrealized_pnl_pct;
  const side = p.side === "long" ? s("pos.onCrest") : s("pos.inTrough");
  // Two lines only: what it is and how it is doing, then the risk. Size, liquidation price and return are on the market screen.
  const liq = dist === null ? null : s("pos.fromLine", { pct: pctFromPct(dist, 1) });
  const size = !hide && p.size > 0 ? s("pos.sizeLine", { size: sizeText(p.market, p.size), market: p.market }) : null;
  const dir = value === null ? 0 : direction(value);
  const tone = dir > 0 ? C.crest : dir < 0 ? C.trough : C.ink;
  const spoken = [
    p.market,
    `${side} ${p.leverage}×`,
    size,
    !hide && value !== null ? `${s("pos.pnlLabel")} ${signedMoney(value)}` : null,
    !hide && roe !== null ? s("pos.roeSpoken", { pct: signedPct(roe, 1) }) : null,
    liq,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <PressableScale
      testID={testID}
      onPress={onPress}
      scaleTo={0.98}
      dim
      accessibilityRole="button"
      accessibilityLabel={spoken}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[3], minHeight: 64 } as ViewStyle, ring((st as { focused?: boolean }).focused)]}
    >
      {!first && <View pointerEvents="none" style={{ position: "absolute", top: 0, left: ROW_TEXT_INSET, right: 0, height: 1, backgroundColor: C.hairline }} />}
      <View>
        <TokenIcon symbol={p.market} size={40} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <MarketSide market={p.market} side={toSide(p.side)} leverage={p.leverage} />
          </View>
          <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
            {hide ? (
              <View style={{ height: 24, justifyContent: "center" }}>
                <HiddenValue compact />
              </View>
            ) : (
              <FlashBack value={value} style={{ borderRadius: 6, paddingHorizontal: 2, marginHorizontal: -2 }}>
                <T testID="open-row-pnl" step="body" weight="semibold" tone={tone} figures numberOfLines={1}>
                  {value === null ? "–" : signedMoney(value)}
                </T>
              </FlashBack>
            )}
          </View>
        </View>
        {liq && (
          // risk: never hidden and never cut; its own line, wrapping only if it must
          <T testID="open-row-liq" step="small" tone={near ? C.trough : C.inkSoft} weight={near ? "medium" : "regular"} figures>
            {liq}
          </T>
        )}
      </View>
      <Chevron />
    </PressableScale>
  );
}

/** The section heading over the open positions, with the count: "Open positions · 2". The same words on Markets and You. */
export function OpenPositionsHeader({ count, style }: { count: number; style?: ViewStyle }) {
  return (
    <View style={[{ paddingTop: space[5], paddingBottom: space[3] }, style]}>
      <T step="section" accessibilityRole="header" accessibilityLabel={`${s("pos.title")}, ${s("pos.countSpoken", { n: count })}`}>
        {s("pos.title")}
        <T step="section" weight="regular" tone={C.inkSoft} figures>{` · ${count}`}</T>
      </T>
    </View>
  );
}

/**
 * The open positions as one card of OpenRows. `pnlFor` lets a screen show a
 * different result per position; by default each shows its unrealized P&L
 * and return on margin.
 */
export function OpenPositionsCard({
  positions,
  hidePnl,
  warnPct,
  onOpen,
  pnlFor,
  testID = "open-card",
}: {
  positions: Position[];
  hidePnl: boolean;
  warnPct?: number;
  onOpen: (p: Position) => void;
  pnlFor?: (p: Position) => { usd: number | null; pct: number | null } | undefined;
  testID?: string;
}) {
  return (
    <Card testID={testID}>
      {positions.map((p, i) => {
        const o = pnlFor?.(p);
        return <OpenRow key={p.id} p={p} first={i === 0} hidePnl={hidePnl} warnPct={warnPct} onPress={() => onOpen(p)} pnl={o?.usd} pnlPct={o?.pct} />;
      })}
    </Card>
  );
}

/** A position row's first line: the ticker (never cut) and the side tag, which drops under it if the row is too narrow. */
export function MarketSide({ market, side, leverage }: { market: string; side: Side; leverage: number | null }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[2], rowGap: 2 }}>
      <T step="body" weight="semibold">
        {market}
      </T>
      {leverage !== null && <SideTag side={side} amplitude={leverage} />}
    </View>
  );
}

/**
 * A closed position as one row: coin logo, market, how it closed, the result,
 * and a chevron. A tap opens the trade's debrief (`onPress` replaces that).
 */
export function ClosedRow({ p, hidePnl, first, onPress }: { p: Position; hidePnl: boolean; first?: boolean; onPress?: () => void }) {
  const liquidated = p.close_reason === "liquidation" || p.status === "liquidated";
  const when = p.closed_at ? new Date(p.closed_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  const sub = [liquidated ? s("extra.closedOnItsOwn") : null, `${p.side === "long" ? s("ticket.sideLong") : s("ticket.sideShort")} ${p.leverage}×`, when].filter(Boolean).join(" · ");
  const hide = hidePnl || p.hidden;
  return (
    <ListRow
      first={first}
      testID="closed-row"
      lead={<TokenIcon symbol={p.market} size={40} />}
      title={p.market}
      sub={sub}
      onPress={onPress ?? (() => router.push({ pathname: "/trade/[id]", params: { id: p.id } }))}
      accessibilityLabel={[p.market, sub, !hide && p.realized_pnl_usd !== null ? pnlText(p.realized_pnl_usd) : null].filter(Boolean).join(", ")}
      right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Pnl value={p.realized_pnl_usd} hidden={hide} />
          <Chevron />
        </View>
      }
    />
  );
}
