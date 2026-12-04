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
import { pnlText } from "../lib/format";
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

/** A result: arrow and "Up $12.40", or the calm hidden state. */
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
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Icon name={up ? "arrow-up" : "arrow-down"} size={big ? 22 : 16} color={tone} />
      <T step={big ? "subtitle" : "body"} weight="medium" tone={tone} figures numberOfLines={1}>
        {pnlText(value)}
      </T>
    </View>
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

/** An open position as one row: coin logo, market, side and leverage, the result. */
export function OpenRow({ p, hidePnl, onPress, first }: { p: Position; hidePnl: boolean; onPress: () => void; first?: boolean }) {
  return (
    <ListRow
      first={first}
      testID="open-row"
      onPress={onPress}
      accessibilityLabel={`${p.market}, ${p.side === "long" ? s("pos.onCrest") : s("pos.inTrough")} ${p.leverage}×`}
      lead={<TokenIcon symbol={p.market} size={40} />}
      title={p.market}
      sub={<SideTag side={toSide(p.side)} amplitude={p.leverage} />}
      right={<Pnl value={p.unrealized_pnl_usd} hidden={hidePnl || p.hidden} />}
    />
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
      sub={[liquidated ? s("extra.closedOnItsOwn") : s("extra.closedByYou"), `${p.side === "long" ? s("ticket.sideLong") : s("ticket.sideShort")} ${p.leverage}×`, when].filter(Boolean).join(" · ")}
      right={<Pnl value={p.realized_pnl_usd} hidden={hidePnl || p.hidden} />}
    />
  );
}
