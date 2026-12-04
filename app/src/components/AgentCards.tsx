/**
 * Agent pieces: the close check-in card (shown inside the close confirm,
 * dismissible in one tap, never holding the close back) and the feed message.
 * Calm, specific, brief, no advice.
 */
import { View } from "react-native";
import type { AgentMessage, CloseCheckin } from "../api/stubs";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { waveName } from "../lib/markets";
import { Badge, IconButton, LinkButton, T } from "./primitives";

export function CheckinCard({ c, onDismiss }: { c: CloseCheckin; onDismiss: () => void }) {
  return (
    <View testID="checkin" accessibilityLabel={s("checkin.title")} style={{ padding: space[4], borderRadius: radius.md, backgroundColor: C.sand, gap: space[2] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <Icon name="wave" size={18} color={C.hero} />
        <T step="body" weight="medium" style={{ flex: 1 }}>
          {s("checkin.title")}
        </T>
        <IconButton icon="close" iconSize={18} size={32} label={s("checkin.dismiss")} onPress={onDismiss} hoverFill={C.stone} />
      </View>
      {c.thesis ? (
        <T step="small" style={{ fontStyle: "italic" }}>
          {s("checkin.yourWords", { words: c.thesis })}
        </T>
      ) : (
        <T step="small" tone={C.inkSoft}>
          {s("checkin.noPlan")}
        </T>
      )}
      {c.invalidations.length > 0 && (
        <T step="small" weight="medium" tone={c.any_hit ? C.trough : C.ink}>
          {c.any_hit ? s("checkin.hit") : s("checkin.notHit")}
        </T>
      )}
      {c.move_sentence && (
        <T step="small" tone={C.inkSoft} figures>
          {c.move_sentence}
        </T>
      )}
      {c.changed.map((line) => (
        <T key={line} step="small" figures>
          {line}
        </T>
      ))}
      <T step="label" weight="regular" tone={C.inkSoft}>
        {s("checkin.foot")}
      </T>
    </View>
  );
}

const SEV_TONE = { high: C.trough, medium: C.hero, low: C.inkSoft } as const;

export function FeedMessage({ m, onDismiss, onOpen }: { m: AgentMessage; onDismiss?: () => void; onOpen?: () => void }) {
  const when = new Date(m.created_at);
  return (
    <View style={{ paddingVertical: space[5], borderTopWidth: 1, borderTopColor: C.stone, gap: space[2], opacity: m.dismissed ? 0.6 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[3] }}>
        <View style={{ width: 8, height: 8, borderRadius: 8, marginTop: 8, backgroundColor: SEV_TONE[m.severity] }} accessible={false} />
        <View style={{ flex: 1, gap: space[1] }}>
          <T step="label" tone={C.inkSoft} figures>
            {[m.market ? waveName(m.market) : null, s(`feed.sev.${m.severity}`), when.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]
              .filter(Boolean)
              .join(" · ")}
          </T>
          <T step="body" weight="medium">
            {m.title}
          </T>
          <T step="small" tone={C.inkSoft} figures>
            {m.body}
          </T>
          {onOpen && m.position_id && <LinkButton label={s("feed.open")} onPress={onOpen} />}
        </View>
        {onDismiss && !m.dismissed && <IconButton icon="close" iconSize={18} size={36} label={s("feed.dismiss")} onPress={onDismiss} />}
        {m.dismissed && <Badge label={s("feed.dismissed")} />}
      </View>
    </View>
  );
}
