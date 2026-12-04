/**
 * Agent pieces: the close check-in card (shown inside the close confirm,
 * dismissible in one tap, never holding the close back) and a feed message.
 * The words come from the backend (template or model, checked there for
 * advice language); the app only lays them out.
 */
import { View } from "react-native";
import { messageMarket, type CheckinCardData } from "../api/cards";
import type { AgentMessage, CloseCheckin } from "../api/types";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { waveName } from "../lib/markets";
import { Badge, IconButton, LinkButton, T } from "./primitives";

export function CheckinCard({ c, onDismiss }: { c: CloseCheckin; onDismiss: () => void }) {
  const card = (c.card ?? {}) as CheckinCardData;
  const words = card.thesis?.in_your_words ?? null;
  const inv = card.invalidation?.status;
  const body = c.message?.body ?? null;
  return (
    <View testID="checkin" style={{ padding: space[4], borderRadius: radius.md, backgroundColor: C.sand, gap: space[2] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <Icon name="wave" size={18} color={C.hero} />
        <T step="body" weight="medium" accessibilityRole="header" style={{ flex: 1 }}>
          {s("checkin.title")}
        </T>
        <IconButton icon="close" iconSize={18} size={32} label={s("checkin.dismiss")} onPress={onDismiss} hoverFill={C.stone} />
      </View>
      {body ? null : words ? (
        <T step="small" style={{ fontStyle: "italic" }}>
          {s("checkin.yourWords", { words })}
        </T>
      ) : (
        <T step="small" tone={C.inkSoft}>
          {s("checkin.noPlan")}
        </T>
      )}
      {(inv === "hit" || (inv === "not_hit" && !body)) && (
        <T step="small" weight="medium" tone={inv === "hit" ? C.trough : C.ink}>
          {inv === "hit" ? s("checkin.hit") : s("checkin.notHit")}
        </T>
      )}
      {body ? (
        <T step="small" figures>
          {body}
        </T>
      ) : (
        <>
          {card.move?.frequency_sentence && (
            <T step="small" tone={C.inkSoft} figures>
              {card.move.frequency_sentence}
            </T>
          )}
          {(card.changes_since_entry ?? []).map((line) => (
            <T key={line} step="small" figures>
              {line}
            </T>
          ))}
        </>
      )}
      <T step="label" weight="regular" tone={C.inkSoft}>
        {s("checkin.foot")}
      </T>
    </View>
  );
}

const SEV_TONE: Record<string, string> = { high: C.trough, medium: C.hero, low: C.inkSoft };
const SEV_KEY = { high: "feed.sev.high", medium: "feed.sev.medium", low: "feed.sev.low" } as const;

export function FeedMessage({ m, onDismiss, onOpen }: { m: AgentMessage; onDismiss?: () => void; onOpen?: (market: string) => void }) {
  const when = new Date(m.created_at);
  const market = messageMarket(m);
  const sev = (m.severity ?? "low") as keyof typeof SEV_KEY;
  const dismissed = !!m.dismissed_at;
  return (
    <View testID="feed-message" style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[2], opacity: dismissed ? 0.6 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[3] }}>
        <View style={{ width: 8, height: 8, borderRadius: 8, marginTop: 8, backgroundColor: SEV_TONE[sev] ?? C.inkSoft }} accessible={false} />
        <View style={{ flex: 1, gap: space[1] }}>
          <T step="label" tone={C.inkSoft} figures>
            {[market ? waveName(market) : null, SEV_KEY[sev] ? s(SEV_KEY[sev]) : null, when.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]
              .filter(Boolean)
              .join(" · ")}
          </T>
          <T step="body" weight="medium">
            {m.title}
          </T>
          <T step="small" tone={C.inkSoft} figures>
            {m.body}
          </T>
          {onOpen && market && <LinkButton label={s("feed.open")} onPress={() => onOpen(market)} />}
        </View>
        {onDismiss && !dismissed && <IconButton icon="close" iconSize={18} size={36} label={s("feed.dismiss")} onPress={onDismiss} />}
        {dismissed && <Badge label={s("feed.dismissed")} />}
      </View>
    </View>
  );
}
