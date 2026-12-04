/**
 * Agent pieces: the close check-in card (shown inside the close confirm,
 * dismissible in one tap, never holding the close back) and a feed message.
 * The words come from the backend (template or model, checked there for
 * advice language); the app only lays them out.
 */
import { Pressable, View } from "react-native";
import { messageMarket, type CheckinCardData } from "../api/cards";
import type { AgentMessage, CloseCheckin } from "../api/types";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { Badge, IconButton, ring, T } from "./primitives";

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

/** One note as one card: what it is about and when, the title, the body. Tap opens the wave; the cross dismisses it. */
export function FeedMessage({ m, onDismiss, onOpen }: { m: AgentMessage; onDismiss?: () => void; onOpen?: (market: string) => void }) {
  const when = new Date(m.created_at);
  const market = messageMarket(m);
  const sev = (m.severity ?? "low") as keyof typeof SEV_KEY;
  const dismissed = !!m.dismissed_at;
  const open = onOpen && market ? () => onOpen(market) : undefined;
  return (
    <Pressable
      testID="feed-message"
      onPress={open}
      disabled={!open}
      accessibilityRole={open ? "button" : undefined}
      accessibilityHint={open ? s("feed.open") : undefined}
      style={(st) => [
        {
          padding: space[4],
          paddingRight: space[2],
          borderRadius: radius.lg,
          backgroundColor: st.pressed ? C.stone : C.sand,
          opacity: dismissed ? 0.6 : 1,
          flexDirection: "row",
          alignItems: "flex-start",
          gap: space[2],
        },
        ring((st as { focused?: boolean }).focused),
      ]}
    >
      <View style={{ flex: 1, gap: space[1] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <View style={{ width: 8, height: 8, borderRadius: 8, backgroundColor: SEV_TONE[sev] ?? C.inkSoft }} accessible={false} />
          <T step="label" tone={C.inkSoft} figures numberOfLines={1} style={{ flexShrink: 1 }}>
            {[market, SEV_KEY[sev] ? s(SEV_KEY[sev]) : null, when.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]
              .filter(Boolean)
              .join(" · ")}
          </T>
        </View>
        <T step="body" weight="medium">
          {m.title}
        </T>
        <T step="small" tone={C.inkSoft} figures>
          {m.body}
        </T>
      </View>
      {onDismiss && !dismissed && <IconButton icon="close" iconSize={18} size={36} label={s("feed.dismiss")} hoverFill={C.stone} onPress={onDismiss} />}
      {dismissed && <Badge label={s("feed.dismissed")} />}
    </Pressable>
  );
}
