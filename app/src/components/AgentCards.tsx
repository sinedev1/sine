/**
 * Agent pieces: the close check-in card (shown inside the close confirm,
 * dismissible in one tap, never holding the close back). The agent's notes
 * in the Agent tab live in components/chat (they are messages in the thread).
 * The words come from the backend (template or model, checked there for
 * advice language); the app only lays them out.
 */
import { View } from "react-native";
import type { CheckinCardData } from "../api/cards";
import type { CloseCheckin } from "../api/types";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { IconButton, T } from "./primitives";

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
