/**
 * The agent's overview (GET /agent/overview), outside the chat and in it.
 *
 * - AgentBrief, on Home between the account card and the open positions: the
 *   one most important item (its title, its sentence with the figures, its
 *   action as a text link), or, when nothing material changed and positions
 *   are open, one calm line with a check. No positions and nothing to say:
 *   nothing at all. A missing route or a failure renders nothing too.
 * - OverviewCards, in the Agent tab under the agent's headline: up to three
 *   items as cards, then "What I'm watching".
 *
 * Every figure comes from the backend's code; nothing here computes one.
 * An "ask" action opens the Agent tab with that question sent (the tab's
 * `ask`/`q` params, sent once); "open_market" opens the market.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { usePolled } from "../api/hooks";
import { briefFor, fetchOverview, type Overview, type OverviewAction, type OverviewItem, type WatchItem } from "../api/overview";
import { clockTime } from "../api/chatThread";
import { Icon } from "../brand/Icon";
import { Arrive } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, elevation, radius, space } from "../theme/tokens";
import { CardButton } from "./chat/ReplyExtras";
import { LinkButton, T } from "./primitives";
import { Card } from "./surface";

/** The overview, polled every minute while signed in. Null data when the route is missing or failing. */
export function useOverview() {
  const { userId } = useSession();
  return usePolled<Overview>(userId ? `overview:${userId}` : null, fetchOverview, 60_000);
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

function WatchingCard({ watching, asOf }: { watching: WatchItem[]; asOf: string }) {
  const [all, setAll] = useState(false);
  const rows = all ? watching : watching.slice(0, WATCH_SHOWN);
  const at = clockTime(asOf);
  return (
    <View testID="overview-watching" style={cardLook}>
      <T step="small" weight="semibold" accessibilityRole="header">
        {s("overview.watching")}
      </T>
      <View>
        {rows.map((w, i) => (
          <View
            key={w.id}
            accessible
            accessibilityLabel={w.detail ? `${w.title}. ${w.detail}` : w.title}
            style={{ paddingVertical: 6, gap: 1, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: C.hairline }}
          >
            <T step="small">{w.title}</T>
            {w.detail ? (
              <T step="label" weight="regular" tone={C.inkSoft} figures>
                {w.detail}
              </T>
            ) : null}
          </View>
        ))}
      </View>
      {watching.length > WATCH_SHOWN && <LinkButton label={all ? s("overview.showLess") : s("overview.showAll", { n: watching.length })} onPress={() => setAll((v) => !v)} />}
      {at ? (
        <T step="label" weight="regular" tone={C.inkSoft} figures>
          {s("chat.asOf", { time: at })}
        </T>
      ) : null}
    </View>
  );
}

/** The cards under the agent's headline in the thread: the items, then what it watches. */
export function OverviewCards({ overview, onAction }: { overview: Overview; onAction: (a: OverviewAction) => void }) {
  if (overview.items.length === 0 && overview.watching.length === 0) return null;
  return (
    <View style={{ gap: space[2] }}>
      {overview.items.map((it) => (
        <ItemCard key={it.id} item={it} onAction={onAction} />
      ))}
      {overview.watching.length > 0 && <WatchingCard watching={overview.watching} asOf={overview.as_of} />}
    </View>
  );
}
