/**
 * "Your positions" and "History" tabs with counts, position rows and calm empty states.
 * Phone layout: market and result on line one, facts in two columns on line two,
 * Close position on line three.
 */
import { Pressable, View } from "react-native";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { t as s } from "../strings";
import { color as C, space, typeScale } from "../theme/tokens";
import { money, pctFromPct, pnlText, priceText, sizeText } from "../lib/format";
import { waveName } from "../lib/markets";
import type { Side } from "../lib/trading";
import { Badge, LinkButton, Pill, ring, T } from "./primitives";
import { HiddenValue } from "./controls";

export type PositionsTab = "open" | "history";

export type OpenRow = {
  id: string;
  symbol: string;
  side: Side;
  amplitude: number;
  /** null when hidden (hide numbers: all) */
  margin: number | null;
  entry: number;
  liquidation: number | null;
  /** the server hid this row's money figures */
  hidden?: boolean;
  /** null when the venue has no mark price yet */
  pnl: number | null;
  /** distance to the closing line, percent */
  liqDistancePct?: number | null;
  hasPlan?: boolean;
};

export type ClosedRow = {
  id: string;
  symbol: string;
  side: Side;
  amplitude: number;
  size: number;
  entry: number;
  exit: number | null;
  pnl: number | null;
  hidden?: boolean;
  reason: "closed" | "liquidated";
};

function Pnl({ value, big, hidden }: { value: number | null; big?: boolean; hidden?: boolean }) {
  if (hidden) return <HiddenValue step={big ? "subtitle" : "body"} />;
  if (value === null)
    return (
      <T step={big ? "subtitle" : "body"} weight="medium" tone={C.inkSoft}>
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

export function SideTag({ side, amplitude }: { side: Side; amplitude: number }) {
  const tone = side === "crest" ? C.crest : C.trough;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Icon name={side} size={18} color={tone} />
      <T step="small" weight="medium" tone={tone} figures>
        {side === "crest" ? s("pos.onCrest") : s("pos.inTrough")}, {amplitude}×
      </T>
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ width: "50%", paddingRight: space[4], marginBottom: space[3] }} accessible accessibilityLabel={`${label}: ${value}`}>
      <T step="label" tone={C.inkSoft}>
        {label}
      </T>
      <T step="small" weight="medium" figures style={{ marginTop: 2 }}>
        {value}
      </T>
    </View>
  );
}

function Market({ symbol, side, amplitude }: { symbol: string; side: Side; amplitude: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], flexShrink: 1 }}>
      <MarketGlyph symbol={symbol} size={32} />
      <View style={{ gap: 2 }}>
        <T step="body" weight="medium">
          {waveName(symbol)}
        </T>
        <SideTag side={side} amplitude={amplitude} />
      </View>
    </View>
  );
}

export function EmptyState({ line, action, onAction }: { line: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ paddingTop: space[7], paddingBottom: space[6], gap: space[2] }}>
      <T step="subtitle" weight="regular" tone={C.inkSoft}>
        {line}
      </T>
      {action && <LinkButton label={action} onPress={onAction} />}
    </View>
  );
}

export function Positions(p: {
  open: OpenRow[];
  history: ClosedRow[];
  tab: PositionsTab;
  onTab: (t: PositionsTab) => void;
  sample?: boolean;
  /** hide per-position results (hide numbers setting) */
  hidePnl?: boolean;
  /** a close is being prepared for this row */
  closingId?: string | null;
  onClose?: (id: string) => void;
  onPlan?: (id: string) => void;
  onChooseWave?: () => void;
  onSelectMarket?: (symbol: string) => void;
}) {
  const tabs: { id: PositionsTab; label: string; count: number }[] = [
    { id: "open", label: s("pos.title"), count: p.open.length },
    { id: "history", label: s("nav.history"), count: p.history.length },
  ];
  return (
    <View testID="positions" style={{ paddingTop: space[5], paddingHorizontal: space[4], paddingBottom: space[9], borderTopWidth: 1, borderTopColor: C.ink }}>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: space[5], alignItems: "center" }}>
        {tabs.map((x) => {
          const on = p.tab === x.id;
          return (
            <Pressable
              key={x.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${x.label}, ${x.count}`}
              onPress={() => p.onTab(x.id)}
              style={(st) => [
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space[2],
                  paddingVertical: space[2],
                  minHeight: 44,
                  borderBottomWidth: 2,
                  borderBottomColor: on ? C.ink : "transparent",
                },
                ring((st as { focused?: boolean }).focused),
              ]}
            >
              <T step="bodyL" weight="medium" tone={on ? C.ink : C.inkSoft} style={{ letterSpacing: typeScale.subtitle.tracking * 19 }}>
                {x.label}
              </T>
              <View style={{ minWidth: 24, height: 24, paddingHorizontal: space[2], borderRadius: 999, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }}>
                <T step="label" figures style={{ letterSpacing: 0 }}>
                  {x.count}
                </T>
              </View>
            </Pressable>
          );
        })}
      </View>

      {p.sample && (p.open.length > 0 || p.history.length > 0) && (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2], marginTop: space[4] }}>
          <Badge label={s("app.sampleBadge")} />
          <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
            {s("app.sampleNote")}
          </T>
        </View>
      )}

      {p.tab === "open" ? (
        p.open.length === 0 ? (
          <EmptyState line={s("empty.positions")} action={s("empty.positionsCta")} onAction={p.onChooseWave} />
        ) : (
          <View style={{ marginTop: space[4] }}>
            {p.open.map((x) => (
              <View key={x.id} style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[4] }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space[4] }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Show ${waveName(x.symbol)}`}
                    onPress={() => p.onSelectMarket?.(x.symbol)}
                    style={(st) => [{ flexShrink: 1 }, ring((st as { focused?: boolean }).focused)]}
                  >
                    <Market symbol={x.symbol} side={x.side} amplitude={x.amplitude} />
                  </Pressable>
                  <View style={{ alignItems: "flex-end" }}>
                    <T step="label" tone={C.inkSoft}>
                      {s("pos.pnl")}
                    </T>
                    <Pnl value={x.pnl} big hidden={p.hidePnl || x.hidden} />
                  </View>
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: -space[3] }}>
                  <Fact label={s("ticket.margin")} value={x.margin !== null ? money(x.margin) : s("hide.hiddenLabel")} />
                  <Fact label={s("ticket.entry")} value={priceText(x.symbol, x.entry)} />
                  <Fact label={s("ticket.liquidation")} value={x.liquidation !== null ? priceText(x.symbol, x.liquidation) : s("pos.notReported")} />
                  {x.liqDistancePct != null && <Fact label={s("pos.room")} value={s("pos.roomValue", { pct: pctFromPct(x.liqDistancePct, 1) })} />}
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space[5], flexWrap: "wrap" }}>
                  <Pill
                    label={p.closingId === x.id ? s("pos.closing") : s("btn.close")}
                    accessibilityLabel={`${s("btn.close")}: ${waveName(x.symbol)}, ${x.side === "crest" ? s("pos.onCrest") : s("pos.inTrough")}`}
                    onPress={() => p.closingId !== x.id && p.onClose?.(x.id)}
                  />
                  {p.onPlan && (
                    <LinkButton
                      label={x.hasPlan ? s("pos.plan") : s("pos.addPlan")}
                      accessibilityRole="button"
                      onPress={() => p.onPlan?.(x.id)}
                    />
                  )}
                </View>
              </View>
            ))}
          </View>
        )
      ) : p.history.length === 0 ? (
        <EmptyState line={s("empty.history")} />
      ) : (
        <View style={{ marginTop: space[4] }}>
          {p.history.map((x) => (
            <View key={x.id} style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[4] }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space[4] }}>
                <Market symbol={x.symbol} side={x.side} amplitude={x.amplitude} />
                <View style={{ alignItems: "flex-end" }}>
                  <T step="label" tone={C.inkSoft}>
                    {x.reason === "liquidated" ? s("extra.closedOnItsOwn") : s("extra.closedByYou")}
                  </T>
                  <Pnl value={x.pnl} hidden={p.hidePnl || x.hidden} />
                </View>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: -space[3] }}>
                <Fact label={s("ticket.size")} value={`${sizeText(x.symbol, x.size)} ${x.symbol}`} />
                <Fact label={s("ticket.entry")} value={priceText(x.symbol, x.entry)} />
                <Fact label={s("extra.exit")} value={x.exit !== null ? priceText(x.symbol, x.exit) : s("pos.notReported")} />
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
