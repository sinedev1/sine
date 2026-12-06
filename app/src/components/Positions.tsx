/**
 * Small position pieces shared by the tabs and the market screen: the side
 * tag, a result with its arrow, a calm empty state and the one-line rows for
 * open and closed positions.
 */
import { View } from "react-native";
import type { Position } from "../api/types";
import { Icon } from "../brand/Icon";
import { TokenIcon } from "../brand/TokenIcon";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { pctFromPct, pnlText } from "../lib/format";
import { FlashBack } from "../lib/motion";
import type { Side } from "../lib/trading";
import { HiddenValue, ListRow } from "./controls";
import { LinkButton, T } from "./primitives";

export const toSide = (x: "long" | "short"): Side => (x === "long" ? "crest" : "trough");

export function SideTag({ side, amplitude, step = "small" }: { side: Side; amplitude: number; step?: "small" | "body" }) {
  const tone = side === "crest" ? C.crest : C.trough;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Icon name={side === "crest" ? "long" : "short"} size={step === "body" ? 20 : 16} color={tone} />
      <T step={step} weight="medium" tone={tone} figures numberOfLines={1}>
        {side === "crest" ? s("pos.onCrest") : s("pos.inTrough")} {amplitude}×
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

/**
 * An open position as one row: coin logo, then the market with its side and
 * leverage on the first line and the distance to liquidation on its own
 * second line, the result at the right. The distance is risk, so it always
 * shows in full (hiding the numbers hides only the result); within `warnPct`
 * it turns the warning tone, as on the You tab.
 */
export function OpenRow({ p, hidePnl, onPress, first, warnPct = LIQ_WARN_PCT, roomy }: { p: Position; hidePnl: boolean; onPress: () => void; first?: boolean; warnPct?: number; roomy?: boolean }) {
  const dist = p.liquidation_distance_pct;
  const near = dist !== null && dist <= warnPct;
  const distLine = dist !== null ? s("pos.fromLine", { pct: pctFromPct(dist, 1) }) : null;
  return (
    <ListRow
      first={first}
      roomy={roomy}
      testID="open-row"
      onPress={onPress}
      accessibilityLabel={[p.market, `${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")} ${p.leverage}×`, distLine].filter(Boolean).join(", ")}
      lead={<TokenIcon symbol={p.market} size={40} />}
      title={<MarketSide market={p.market} side={toSide(p.side)} leverage={p.leverage} />}
      sub={
        distLine ? (
          <T testID="open-row-liq" step="small" tone={near ? C.trough : C.inkSoft} weight={near ? "medium" : "regular"} figures>
            {distLine}
          </T>
        ) : undefined
      }
      right={<Pnl value={p.unrealized_pnl_usd} hidden={hidePnl || p.hidden} />}
    />
  );
}

/** A position row's first line: the ticker (never cut) and the side tag, which drops under it if the row is too narrow. */
export function MarketSide({ market, side, leverage }: { market: string; side: Side; leverage: number | null }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[2], rowGap: 2 }}>
      <T step="body" weight="medium">
        {market}
      </T>
      {leverage !== null && <SideTag side={side} amplitude={leverage} />}
    </View>
  );
}

/** A closed position as one row: coin logo, market, how it closed, the result. */
export function ClosedRow({ p, hidePnl, first }: { p: Position; hidePnl: boolean; first?: boolean }) {
  const liquidated = p.close_reason === "liquidation" || p.status === "liquidated";
  const when = p.closed_at ? new Date(p.closed_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  return (
    <ListRow
      first={first}
      testID="closed-row"
      lead={<TokenIcon symbol={p.market} size={40} />}
      title={p.market}
      sub={[liquidated ? s("extra.closedOnItsOwn") : null, `${p.side === "long" ? s("ticket.sideLong") : s("ticket.sideShort")} ${p.leverage}×`, when].filter(Boolean).join(" · ")}
      right={<Pnl value={p.realized_pnl_usd} hidden={hidePnl || p.hidden} />}
    />
  );
}
