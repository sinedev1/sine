/**
 * The small pieces under an agent reply: up to four cards and up to two pill
 * buttons. A facts card holds the figures as they were when the reply was
 * written (stamped "As of"); a position card is live (it reads the open
 * positions the app polls, marked "Live") and carries "View position" and,
 * once per position in the thread, "Write a plan"; a market card links to
 * the market. The reply's words stay short; the figures live here.
 * On a reply that just arrived they rise in after the text, one after
 * another (small arrivals: 4px; with reduced motion they simply appear).
 * A missing figure is left out. Cards are raised shell surfaces; the buttons
 * are small shell pills with a lighter lift.
 */
import { type ReactNode } from "react";
import { View, type ViewStyle } from "react-native";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import type { ChatAction, ChatCard, FactsCard, MarketCard, PositionCard } from "../../api/chatContent";
import { clockTime } from "../../api/chatThread";
import { Icon, type IconName } from "../../brand/Icon";
import { TokenIcon } from "../../brand/TokenIcon";
import { pctFromPct, priceText } from "../../lib/format";
import { Arrive, PressableScale } from "../../lib/motion";
import { t as s } from "../../strings";
import { color as C, duration, elevation, radius, space } from "../../theme/tokens";
import { useAccount } from "../../session/AccountProvider";
import { useHidden } from "../../session/SessionProvider";
import { SideTag, toSide } from "../Positions";
import { ring, T } from "../primitives";
import { CalcCard } from "./CalcCard";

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

/** A small dot and a word: these figures update (never colour alone). */
export function LiveMark() {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }} accessible accessibilityLabel={s("chat.liveLabel")}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: C.crest }} />
      <T step="label" weight="medium" tone={C.crest}>
        {s("chat.live")}
      </T>
    </View>
  );
}

/** A quiet text button inside a card (44pt tall touch area). */
export function CardButton({ label, icon, hint, onPress, testID }: { label: string; icon?: IconName; hint: string; onPress: () => void; testID?: string }) {
  return (
    <PressableScale
      testID={testID}
      haptic="selection"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={{ top: 6, bottom: 6 }}
      style={(st) => [
        {
          minHeight: 32,
          flexDirection: "row",
          alignItems: "center",
          gap: space[1] + 2,
          paddingHorizontal: space[3],
          borderRadius: radius.round,
          backgroundColor: (st as St).pressed || (st as St).hovered ? C.stone : C.sand,
        } as ViewStyle,
        ring((st as St).focused),
      ]}
    >
      {icon && <Icon name={icon} size={14} color={C.hero} />}
      <T step="small" weight="medium" numberOfLines={1}>
        {label}
      </T>
    </PressableScale>
  );
}

/**
 * One of the trader's positions, kept live: the figures come from the open
 * positions the app polls, not from when the reply was written (the reply's
 * words and facts card are the snapshot). A position no longer open says so
 * and keeps the figures it had, muted. Never P&L.
 * `plan`: this card hosts the thread's one "Write a plan" for the position;
 * `challenge`: its one "Challenge my plan" (the position has a plan).
 */
function PositionCardView({ c, onOpen, onPlan, onChallenge }: { c: PositionCard; onOpen: (symbol: string) => void; onPlan?: () => void; onChallenge?: () => void }) {
  const { open, portfolio } = useAccount();
  const live = open.find((p) => p.id === c.position_id) ?? null;
  const known = !!portfolio.data;
  const closed = known && !live;
  const move = live && live.mark_price !== null && live.entry_price ? ((live.mark_price - live.entry_price) / live.entry_price) * 100 : c.move_since_entry_pct;
  const liq = live ? live.liquidation_distance_pct : c.liquidation_distance_pct;
  const leverage = live?.leverage ?? c.leverage;
  const lines = [move !== null ? moveLine(move) : null, liq !== null ? s("pos.fromLine", { pct: pctFromPct(liq, 1) }) : null].filter((x): x is string => x !== null);
  const sideWord = c.side === "long" ? s("pos.onCrest") : s("pos.inTrough");
  const lev = Number.isInteger(leverage) ? leverage : Math.round(leverage * 10) / 10;
  const showPlan = !!onPlan && !!live && !live.has_thesis;
  const showChallenge = !!onChallenge && !!live && live.has_thesis;
  return (
    <View testID={`chat-card-position-${c.position_id}`} style={{ borderRadius: radius.lg, backgroundColor: C.shell, ...elevation.raised }}>
      <PressableScale
        scaleTo={0.98}
        onPress={() => onOpen(c.market)}
        accessibilityRole="button"
        accessibilityLabel={[`${c.market}, ${sideWord} ${lev}×`, ...lines, live ? s("chat.live") : closed ? s("chat.posClosed") : null].filter(Boolean).join(", ")}
        accessibilityHint={s("chat.viewPositionHint")}
        style={(st) => cardStyle(st as St)}
      >
        <View style={{ opacity: closed ? 0.6 : 1 }}>
          <TokenIcon symbol={c.market} size={32} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
            <T step="body" weight="medium" numberOfLines={1}>
              {c.market}
            </T>
            <SideTag side={toSide(c.side)} amplitude={lev} />
            <View style={{ flex: 1 }} />
            {live ? (
              <LiveMark />
            ) : closed ? (
              <T step="label" weight="medium" tone={C.inkSoft}>
                {s("chat.posClosed")}
              </T>
            ) : null}
          </View>
          {lines.length > 0 && (
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {lines.join(" · ")}
            </T>
          )}
        </View>
        <Icon name="chevron-right" size={16} color={C.inkSoft} />
      </PressableScale>
      {!closed && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingHorizontal: space[3], paddingBottom: space[3], paddingTop: 2 }}>
          {/* the card itself opens the position: with "Challenge my plan" beside it the two would not fit on one line */}
          {!showChallenge && <CardButton testID="chat-card-view" label={s("chat.viewPosition")} hint={s("chat.viewPositionHint")} onPress={() => onOpen(c.market)} />}
          {showPlan && <CardButton testID="chat-action-write_plan" icon="plan" label={s("chat.writePlan")} hint={s("chat.actionPlanHint")} onPress={onPlan!} />}
          {showChallenge && <CardButton testID="chat-card-challenge" icon="plan" label={s("chat.challenge")} hint={s("chat.challengeHint")} onPress={onChallenge!} />}
        </View>
      )}
    </View>
  );
}

const ROW_TONE = { gain: C.crest, loss: C.trough, risk: C.trough } as const;

/**
 * Figures as they were when the reply was written: a title, label and value
 * rows (tabular numerals, label left, value right), a warning when a scenario
 * crosses liquidation, a note, and the time. It never updates; the position
 * card under it is the live one. P&L rows are left out while numbers are hidden.
 */
function FactsCardView({ c }: { c: FactsCard }) {
  const hidden = useHidden();
  const rows = c.rows.filter((r) => !(r.pnl && hidden.pnl));
  const at = clockTime(c.as_of);
  const dropped = rows.length < c.rows.length;
  return (
    <View
      testID={`chat-card-facts-${c.kind}`}
      accessible
      accessibilityLabel={[s("chat.factsLabel", { title: c.title, time: at }), ...rows.map((r) => `${r.label} ${r.value}${r.sub ? `, ${r.sub}` : ""}`), c.warning, c.note].filter(Boolean).join(". ")}
      style={{ borderRadius: radius.lg, backgroundColor: C.shell, paddingVertical: space[3], paddingHorizontal: space[4], gap: space[2], ...elevation.raised }}
    >
      <T step="small" weight="semibold">
        {c.title}
      </T>
      <View>
        {rows.map((r, i) => {
          const risk = r.tone === "risk";
          return (
            <View
              key={`${r.label}:${i}`}
              style={{ flexDirection: "row", alignItems: "flex-start", gap: space[3], paddingVertical: 6, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: C.hairline }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[1], flexShrink: 1, paddingTop: 1 }}>
                {risk && <TriangleAlert size={13} color={C.trough} strokeWidth={2.2} />}
                <T step="small" tone={C.inkSoft}>
                  {r.label}
                </T>
              </View>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <T step="small" weight="medium" figures tone={r.tone ? ROW_TONE[r.tone] : C.ink} style={{ textAlign: "right" }}>
                  {r.value}
                </T>
                {r.sub ? (
                  <T step="label" weight="regular" tone={C.inkSoft} figures style={{ textAlign: "right" }}>
                    {r.sub}
                  </T>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
      {c.warning ? (
        <View style={{ flexDirection: "row", gap: space[2], padding: space[3] - 2, borderRadius: radius.nested, backgroundColor: C.troughSoft }}>
          <TriangleAlert size={16} color={C.trough} strokeWidth={2.2} />
          <T step="label" weight="regular" style={{ flex: 1 }}>
            {c.warning}
          </T>
        </View>
      ) : null}
      {(c.note || dropped || at) && (
        <View style={{ gap: 2 }}>
          {(c.note || dropped) && (
            <T step="label" weight="regular" tone={C.inkSoft}>
              {[dropped ? s("chat.factsHidden") : null, c.note].filter(Boolean).join(" · ")}
            </T>
          )}
          {at ? (
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {s("chat.asOf", { time: at })}
            </T>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function ReplyCards({
  cards,
  fresh,
  onOpenMarket,
  planFor = [],
  onWritePlan,
  challengeFor = [],
  onChallenge,
}: {
  cards: ChatCard[];
  fresh?: boolean;
  onOpenMarket: (symbol: string) => void;
  /** positions this reply shows the thread's one "Write a plan" for */
  planFor?: string[];
  onWritePlan?: (positionId: string, market: string) => void;
  /** positions this reply shows the thread's one "Challenge my plan" for */
  challengeFor?: string[];
  onChallenge?: (positionId: string, market: string) => void;
}) {
  if (cards.length === 0) return null;
  return (
    <View style={{ gap: space[2] }} accessibilityLabel={s("chat.cards")}>
      {cards.map((c, i) => (
        <Appear key={`${c.type}:${c.type === "market" ? c.symbol : c.type === "facts" || c.type === "calc" ? `${c.kind}:${"position_id" in c ? c.position_id : ""}` : c.position_id}:${i}`} fresh={fresh} index={i}>
          {c.type === "market" ? (
            <MarketCardView c={c} onOpen={onOpenMarket} />
          ) : c.type === "facts" ? (
            <FactsCardView c={c} />
          ) : c.type === "calc" ? (
            <CalcCard c={c} />
          ) : (
            <PositionCardView
              c={c}
              onOpen={onOpenMarket}
              onPlan={onWritePlan && planFor.includes(c.position_id) ? () => onWritePlan(c.position_id, c.market) : undefined}
              onChallenge={onChallenge && challengeFor.includes(c.position_id) ? () => onChallenge(c.position_id, c.market) : undefined}
            />
          )}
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
      return { icon: "plan", tone: C.hero, hint: a.draft ? s("chat.planDraftHint") : s("chat.actionPlanHint") };
    case "confirm_watch":
      return { icon: "eye", tone: C.hero, hint: "" };
  }
};

/** a lighter lift than a card: a pill is small */
const PILL_LIFT = { ...elevation.raised, shadowOpacity: 0.09, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } };

/**
 * The pill buttons under a reply. "Write a plan" shows here only when this
 * reply hosts the thread's one plan button for that position and has no
 * position card for it (then the card carries it). A plan drafted from the
 * conversation ("Turn this into a plan") shows on its reply while the
 * position is open: it opens the plan sheet filled in.
 */
export function ReplyActions({
  actions,
  fresh,
  startIndex = 0,
  handlers,
  planFor = [],
  cards = [],
}: {
  actions: ChatAction[];
  fresh?: boolean;
  startIndex?: number;
  handlers: ActionHandlers;
  planFor?: string[];
  cards?: ChatCard[];
}) {
  const onCard = (id: string) => cards.some((c) => c.type === "position" && c.position_id === id);
  // a watch to confirm is its own card (WatchConfirm), never a pill
  // a drafted plan ("Turn this into a plan") always shows while its position is open; a plain one once per position
  const shown = actions.filter(
    (a) => a.type !== "confirm_watch" && handlers.can(a) && (a.type !== "write_plan" || !!a.draft || (planFor.includes(a.position_id) && !onCard(a.position_id))),
  );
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
