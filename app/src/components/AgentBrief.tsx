/**
 * The agent's overview (GET /agent/overview), outside the chat and in it.
 *
 * - AgentBrief, on Home between the account card and the open positions: the
 *   one most important item (its title, its sentence with the figures, its
 *   action as a text link), or, when nothing material changed and positions
 *   are open, one calm line with a check. No positions and nothing to say:
 *   nothing at all. A missing route or a failure renders nothing too.
 * - OverviewCards, in the Agent tab under the agent's headline: up to three
 *   items as cards, then "What I'm watching": the trader's own watches first
 *   (each can be paused or deleted, components/WatchRows), then what the
 *   settings and plans watch, then "Watch for something", which puts the
 *   cursor in the message field. Then "Worth understanding" (GET
 *   /markets/notable): a short quiet list of markets where something
 *   measurably unusual is happening, held markets first, each row opening
 *   its market, closed by "Selected for relevance, not predicted returns."
 *   An empty list or a failure shows nothing.
 *
 * Every figure comes from the backend's code; nothing here computes one.
 * An "ask" action opens the Agent tab with that question sent (the tab's
 * `ask`/`q` params, sent once); "open_market" opens the market.
 */
import { useState } from "react";
import { View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { usePolled } from "../api/hooks";
import { fetchNotable, type Notable } from "../api/notable";
import { othersWatched } from "../api/watches";
import { TokenIcon } from "../brand/TokenIcon";
import { briefFor, fetchOverview, type Overview, type OverviewAction, type OverviewItem, type WatchItem } from "../api/overview";
import { clockTime } from "../api/chatThread";
import { Icon } from "../brand/Icon";
import { Arrive, PressableScale } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, elevation, radius, space } from "../theme/tokens";
import { CardButton } from "./chat/ReplyExtras";
import { LinkButton, T } from "./primitives";
import { Card } from "./surface";
import { useWatches, WatchRows } from "./WatchRows";

/** The overview, polled every minute while signed in. Null data when the route is missing or failing. */
export function useOverview() {
  const { userId } = useSession();
  return usePolled<Overview>(userId ? `overview:${userId}` : null, fetchOverview, 60_000);
}

/** The notable markets, every five minutes while signed in. Null data when the route is missing or failing. */
export function useNotable() {
  const { userId } = useSession();
  return usePolled<Notable>(userId ? `notable:${userId}` : null, fetchNotable, 300_000);
}

/** Opens the Agent tab with this question sent once. */
export const askAgent = (prompt: string) => router.navigate({ pathname: "/agent", params: { ask: String(Date.now()), q: prompt } });
const openMarket = (symbol: string) => router.push({ pathname: "/market/[symbol]", params: { symbol } });

export const runOverviewAction = (a: OverviewAction) => (a.type === "ask" ? askAgent(a.prompt) : openMarket(a.symbol));

/* ------------------------------------------------------------------ Home */

export function AgentBrief({ overview, hasPositions }: { overview: Overview | null; hasPositions: boolean }) {
  const b = briefFor(overview, hasPositions);
  if (!b) return null;
  if (b.kind === "quiet") {
    return (
      <Arrive small>
        <Card testID="agent-brief" style={{ marginTop: space[3], paddingVertical: space[3] }}>
          <View accessible accessibilityLabel={`${s("brief.from")}: ${s("brief.quiet")}`} style={{ flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 24 }}>
            <Icon name="check-circle" size={18} color={C.hero} />
            <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
              {s("brief.quiet")}
            </T>
          </View>
        </Card>
      </Arrive>
    );
  }
  const { item } = b;
  return (
    <Arrive small>
      <Card testID="agent-brief" style={{ marginTop: space[3], paddingVertical: space[4], gap: space[2] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Icon name="agent" size={16} color={C.hero} />
          <T step="label" weight="medium" tone={C.inkSoft}>
            {s("brief.from")}
          </T>
        </View>
        <View accessible accessibilityLabel={`${item.title}. ${item.body}`} style={{ gap: 2 }}>
          <T step="body" weight="semibold">
            {item.title}
          </T>
          <T step="small" figures>
            {item.body}
          </T>
        </View>
        {item.action && (
          <View style={{ minHeight: 32, justifyContent: "center" }}>
            <LinkButton label={item.action.label} accessibilityRole={item.action.type === "open_market" ? "link" : "button"} onPress={() => runOverviewAction(item.action!)} />
          </View>
        )}
      </Card>
    </Arrive>
  );
}

/* ------------------------------------------------------------------ Agent tab */

const cardLook = { borderRadius: radius.lg, backgroundColor: C.shell, paddingVertical: space[3], paddingHorizontal: space[4], gap: space[2], ...elevation.raised } as const;

function ItemCard({ item, onAction }: { item: OverviewItem; onAction: (a: OverviewAction) => void }) {
  return (
    <View testID={`overview-item-${item.kind}`} style={cardLook}>
      <View accessible accessibilityLabel={`${item.title}. ${item.body}`} style={{ gap: 2 }}>
        <T step="small" weight="semibold">
          {item.title}
        </T>
        <T step="small" figures>
          {item.body}
        </T>
      </View>
      {item.action && (
        <View style={{ flexDirection: "row" }}>
          <CardButton
            testID={`overview-action-${item.action.type}`}
            icon={item.action.type === "ask" ? "agent" : "markets"}
            label={item.action.label}
            hint={item.action.type === "ask" ? s("brief.askHint") : s("brief.marketHint")}
            onPress={() => onAction(item.action!)}
          />
        </View>
      )}
    </View>
  );
}

/** Up to four rows show; the rest behind "Show all". */
const WATCH_SHOWN = 4;

type St = { pressed?: boolean; hovered?: boolean };

/** "Watch for something": a quiet row at the foot of the card that puts the cursor in the message field. */
function WatchForEntry({ onPress, first }: { onPress: () => void; first: boolean }) {
  return (
    <PressableScale
      testID="watch-for"
      haptic="selection"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={s("watch.entry")}
      accessibilityHint={s("watch.entryHint")}
      style={(st) => ({
        minHeight: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: space[2],
        marginHorizontal: -space[2],
        paddingHorizontal: space[2],
        borderRadius: radius.md,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: C.hairline,
        backgroundColor: (st as St).pressed || (st as St).hovered ? C.sand : "transparent",
      }) as ViewStyle}
    >
      <Icon name="plus" size={16} color={C.hero} />
      <T step="small" weight="medium" tone={C.hero}>
        {s("watch.entry")}
      </T>
    </PressableScale>
  );
}

function WatchingCard({ watching, asOf, onWatchFor }: { watching: WatchItem[]; asOf: string; onWatchFor?: () => void }) {
  const [all, setAll] = useState(false);
  // the trader's own watches first, each with its own controls; the rest (settings, plans) after them
  const own = useWatches().data ?? [];
  const others = othersWatched(watching, own);
  const rows = all ? others : others.slice(0, WATCH_SHOWN);
  const at = clockTime(asOf);
  return (
    <View testID="overview-watching" style={cardLook}>
      <T step="small" weight="semibold" accessibilityRole="header">
        {s("overview.watching")}
      </T>
      <View>
        <WatchRows watches={own} />
        {rows.map((w, i) => (
          <View
            key={w.id}
            accessible
            accessibilityLabel={w.detail ? `${w.title}. ${w.detail}` : w.title}
            style={{ paddingVertical: 6, gap: 1, borderTopWidth: i === 0 && own.length === 0 ? 0 : 1, borderTopColor: C.hairline }}
          >
            <T step="small">{w.title}</T>
            {w.detail ? (
              <T step="label" weight="regular" tone={C.inkSoft} figures>
                {w.detail}
              </T>
            ) : null}
          </View>
        ))}
        {onWatchFor && <WatchForEntry onPress={onWatchFor} first={own.length === 0 && rows.length === 0} />}
      </View>
      {others.length > WATCH_SHOWN && <LinkButton label={all ? s("overview.showLess") : s("overview.showAll", { n: others.length })} onPress={() => setAll((v) => !v)} />}
      {at && (own.length > 0 || rows.length > 0) ? (
        <T step="label" weight="regular" tone={C.inkSoft} figures>
          {s("chat.asOf", { time: at })}
        </T>
      ) : null}
    </View>
  );
}

/** "Worth understanding": one quiet row per market (ticker, tag, what is unusual), each opening its market. */
function NotableCard({ notable }: { notable: Notable }) {
  return (
    <View testID="notable" style={cardLook}>
      <T step="label" weight="medium" tone={C.inkSoft} accessibilityRole="header">
        {s("notable.title")}
      </T>
      <View>
        {notable.items.map((it, i) => (
          <PressableScale
            key={it.symbol}
            testID={`notable-${it.symbol}`}
            onPress={() => openMarket(it.symbol)}
            accessibilityRole="link"
            accessibilityLabel={`${it.symbol}, ${it.tag}. ${it.title}. ${it.body}`}
            accessibilityHint={s("notable.rowHint")}
            style={(st) => ({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: space[3],
              paddingVertical: space[2],
              marginHorizontal: -space[2],
              paddingHorizontal: space[2],
              borderRadius: radius.md,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: C.hairline,
              backgroundColor: (st as St).pressed || (st as St).hovered ? C.sand : "transparent",
            }) as ViewStyle}
          >
            <View style={{ paddingTop: 2 }}>
              <TokenIcon symbol={it.symbol} size={24} />
            </View>
            <View style={{ flex: 1, gap: 1 }}>
              <T step="small" weight="semibold">
                {`${it.symbol}  `}
                <T step="label" weight="medium" tone={it.held ? C.hero : C.inkSoft}>
                  {it.tag}
                </T>
              </T>
              <T step="small" figures>
                {it.title}
              </T>
              <T step="label" weight="regular" tone={C.inkSoft} figures>
                {it.body}
              </T>
            </View>
          </PressableScale>
        ))}
      </View>
      <T step="label" weight="regular" tone={C.inkSoft}>
        {notable.note ?? s("notable.note")}
      </T>
    </View>
  );
}

/** The cards under the agent's headline in the thread: the items, then what it watches, then the notable markets. */
export function OverviewCards({
  overview,
  notable,
  onAction,
  onWatchFor,
}: {
  overview: Overview;
  notable?: Notable | null;
  onAction: (a: OverviewAction) => void;
  onWatchFor?: () => void;
}) {
  const hasNotable = !!notable && notable.items.length > 0;
  if (overview.items.length === 0 && overview.watching.length === 0 && !onWatchFor && !hasNotable) return null;
  return (
    <View style={{ gap: space[2] }}>
      {overview.items.map((it) => (
        <ItemCard key={it.id} item={it} onAction={onAction} />
      ))}
      {(overview.watching.length > 0 || onWatchFor) && <WatchingCard watching={overview.watching} asOf={overview.as_of} onWatchFor={onWatchFor} />}
      {hasNotable && <NotableCard notable={notable} />}
    </View>
  );
}
