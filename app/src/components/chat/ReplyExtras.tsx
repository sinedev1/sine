/**
 * The small pieces under an agent reply: up to three cards (a market, one of
 * the trader's positions) and up to two pill buttons. The reply's words are
 * the answer; these only support it, so they stay compact and quiet.
 * On a reply that just arrived they rise in after the text, one after
 * another (small arrivals: 4px; with reduced motion they simply appear).
 * A missing figure is left out. Cards are raised shell surfaces; the buttons
 * are small shell pills with a lighter lift.
 */
import { type ReactNode } from "react";
import { View, type ViewStyle } from "react-native";
import type { ChatAction, ChatCard, MarketCard, PositionCard } from "../../api/chatContent";
import { Icon, type IconName } from "../../brand/Icon";
import { TokenIcon } from "../../brand/TokenIcon";
import { pctFromPct, priceText } from "../../lib/format";
import { Arrive, PressableScale } from "../../lib/motion";
import { t as s } from "../../strings";
import { color as C, duration, elevation, radius, space } from "../../theme/tokens";
import { SideTag, toSide } from "../Positions";
import { ring, T } from "../primitives";

type St = { pressed?: boolean; hovered?: boolean; focused?: boolean };

/** cards and buttons start once the bubble is mostly in, then follow one another (the shared stagger) */
function Appear({ fresh, index, children }: { fresh?: boolean; index: number; children: ReactNode }) {
  return (
    <Arrive enabled={!!fresh} small delay={duration.base} index={index} ms={duration.base}>
      {children}
    </Arrive>
  );
}

const cardStyle = (st: St): ViewStyle[] => [
  {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[2] + 2,
    paddingHorizontal: space[3],
    borderRadius: radius.lg,
    backgroundColor: st.pressed || st.hovered ? C.sand : C.shell,
  },
  ring(st.focused) as ViewStyle,
];

const fundingLine = (rate: number) =>
  rate === 0 ? s("market.pullFlat") : s(rate > 0 ? "chat.fundingLongs" : "chat.fundingShorts", { rate: pctFromPct(Math.abs(rate), 4) });

function MarketCardView({ c, onOpen }: { c: MarketCard; onOpen: (symbol: string) => void }) {
  const chg = c.change_24h_pct;
  const up = (chg ?? 0) >= 0;
  const spoken = [
    s("chat.cardMarketLabel", { market: c.symbol, name: c.name }),
    c.price_usd !== null ? priceText(c.symbol, c.price_usd) : null,
    chg !== null ? `${up ? s("extra.rising") : s("extra.falling")} ${pctFromPct(Math.abs(chg))} ${s("market.today")}` : null,
    c.funding_rate_pct !== null ? fundingLine(c.funding_rate_pct) : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <PressableScale
      testID={`chat-card-market-${c.symbol}`}
      scaleTo={0.98}
      onPress={() => onOpen(c.symbol)}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint={s("chat.cardOpenHint")}
      lift={elevation.raised}
      style={(st) => cardStyle(st as St)}
    >
      <TokenIcon symbol={c.symbol} size={32} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space[2] }}>
          <T step="body" weight="medium" numberOfLines={1} style={{ flexShrink: 0 }}>
            {c.symbol}
          </T>
          {c.name !== c.symbol && (
            <T step="small" tone={C.inkSoft} numberOfLines={1} style={{ flexShrink: 1 }}>
              {c.name}
            </T>
          )}
        </View>
        {c.funding_rate_pct !== null && (
          <T step="label" weight="regular" tone={C.inkSoft} figures numberOfLines={1}>
            {fundingLine(c.funding_rate_pct)}
          </T>
        )}
      </View>
      {(c.price_usd !== null || chg !== null) && (
        <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
          {c.price_usd !== null && (
            <T step="small" weight="medium" figures numberOfLines={1}>
              {priceText(c.symbol, c.price_usd)}
            </T>
          )}
          {chg !== null && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <Icon name={up ? "arrow-up" : "arrow-down"} size={12} color={up ? C.crest : C.trough} />
              <T step="label" weight="medium" tone={up ? C.crest : C.trough} figures>
                {pctFromPct(Math.abs(chg))}
              </T>
            </View>
          )}
        </View>
      )}
    </PressableScale>
  );
}

const moveLine = (pct: number) =>
  Math.abs(pct) < 0.005 ? s("chat.cardMoveFlat") : s(pct > 0 ? "chat.cardMoveUp" : "chat.cardMoveDown", { pct: pctFromPct(Math.abs(pct)) });

/** One of the trader's positions: market, side and leverage, the price move since entry, the room to liquidation. Never P&L. */
function PositionCardView({ c, onOpen }: { c: PositionCard; onOpen: (symbol: string) => void }) {
  const lines = [
    c.move_since_entry_pct !== null ? moveLine(c.move_since_entry_pct) : null,
    c.liquidation_distance_pct !== null ? s("pos.fromLine", { pct: pctFromPct(c.liquidation_distance_pct, 1) }) : null,
  ].filter((x): x is string => x !== null);
  const sideWord = c.side === "long" ? s("pos.onCrest") : s("pos.inTrough");
  return (
    <PressableScale
      testID={`chat-card-position-${c.position_id}`}
      scaleTo={0.98}
      onPress={() => onOpen(c.market)}
      accessibilityRole="button"
      accessibilityLabel={[`${c.market}, ${sideWord} ${c.leverage}×`, ...lines].join(", ")}
      accessibilityHint={s("chat.cardOpenHint")}
      lift={elevation.raised}
      style={(st) => cardStyle(st as St)}
    >
      <TokenIcon symbol={c.market} size={32} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <T step="body" weight="medium" numberOfLines={1}>
            {c.market}
          </T>
          <SideTag side={toSide(c.side)} amplitude={c.leverage} />
        </View>
        {lines.length > 0 && (
          <T step="label" weight="regular" tone={C.inkSoft} figures numberOfLines={2}>
            {lines.join(" · ")}
          </T>
        )}
      </View>
      <Icon name="chevron-right" size={16} color={C.inkSoft} />
    </PressableScale>
  );
}

export function ReplyCards({ cards, fresh, onOpenMarket }: { cards: ChatCard[]; fresh?: boolean; onOpenMarket: (symbol: string) => void }) {
  if (cards.length === 0) return null;
  return (
    <View style={{ gap: space[2] }} accessibilityLabel={s("chat.cards")}>
      {cards.map((c, i) => (
        <Appear key={`${c.type}:${c.type === "market" ? c.symbol : c.position_id}:${i}`} fresh={fresh} index={i}>
          {c.type === "market" ? <MarketCardView c={c} onOpen={onOpenMarket} /> : <PositionCardView c={c} onOpen={onOpenMarket} />}
        </Appear>
      ))}
    </View>
  );
}

export type ActionHandlers = {
  /** false when the action cannot be followed here (a plan for a position that is not known): it is not shown */
  can: (a: ChatAction) => boolean;
  run: (a: ChatAction) => void;
};

const actionLook = (a: ChatAction): { icon: IconName; tone: string; hint: string } => {
  switch (a.type) {
    case "open_market":
      return { icon: "markets", tone: C.ink, hint: s("chat.actionMarketHint") };
    case "draft_order":
      return { icon: a.side === "long" ? "long" : "short", tone: a.side === "long" ? C.crest : C.trough, hint: s("chat.actionOrderHint") };
    case "write_plan":
      return { icon: "plan", tone: C.hero, hint: s("chat.actionPlanHint") };
  }
};

/** a lighter lift than a card: a pill is small */
const PILL_LIFT = { ...elevation.raised, shadowOpacity: 0.09, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } };

export function ReplyActions({ actions, fresh, startIndex = 0, handlers }: { actions: ChatAction[]; fresh?: boolean; startIndex?: number; handlers: ActionHandlers }) {
  const shown = actions.filter(handlers.can);
  if (shown.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
      {shown.map((a, i) => {
        const look = actionLook(a);
        return (
          <Appear key={`${a.type}:${i}`} fresh={fresh} index={startIndex + i}>
            <PressableScale
              testID={`chat-action-${a.type}`}
              haptic="selection"
              onPress={() => handlers.run(a)}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              accessibilityHint={look.hint}
              hitSlop={{ top: 4, bottom: 4 }}
              lift={PILL_LIFT}
              style={(st) => [
                {
                  minHeight: 36,
                  maxWidth: "100%",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space[2],
                  paddingLeft: space[3],
                  paddingRight: space[3] + 2,
                  borderRadius: radius.round,
                  backgroundColor: (st as St).pressed || (st as St).hovered ? C.sand : C.shell,
                } as ViewStyle,
                ring((st as St).focused),
              ]}
            >
              <Icon name={look.icon} size={16} color={look.tone} />
              <T step="small" weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
                {a.label}
              </T>
            </PressableScale>
          </Appear>
        );
      })}
    </View>
  );
}
