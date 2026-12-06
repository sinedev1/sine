/**
 * The confirmation card for a watch, in the agent thread: "Here is what I
 * understood", sine's reading of the trader's words, then "Start watching"
 * and "Not this". Nothing is saved until the trader taps "Start watching"
 * (POST /watches). The outcome is kept per card id for the app's life, so a
 * thread that re-renders or remounts never asks twice.
 */
import { useState } from "react";
import { View } from "react-native";
import { saveWatch, type WatchDraft } from "../api/watches";
import { notifyWatchesChanged } from "./WatchRows";
import { Icon } from "../brand/Icon";
import { Arrive } from "../lib/motion";
import { t as s } from "../strings";
import { color as C, elevation, radius, space } from "../theme/tokens";
import { Button, T } from "./primitives";

type Phase = "open" | "saving" | "saved" | "declined";
const HALF = { flex: 1, minWidth: 0, alignSelf: "stretch", paddingHorizontal: space[3] } as const;
const decided = new Map<string, Phase>();

export function WatchConfirm({ id, draft, onSaved }: { id: string; draft: WatchDraft; onSaved?: () => void }) {
  const [phase, setPhaseState] = useState<Phase>(() => decided.get(id) ?? "open");
  const [error, setError] = useState<string | null>(null);
  const setPhase = (p: Phase) => {
    decided.set(id, p);
    setPhaseState(p);
  };
  const start = () => {
    if (phase !== "open") return;
    setError(null);
    setPhase("saving");
    saveWatch(draft)
      .then(() => {
        setPhase("saved");
        notifyWatchesChanged();
        onSaved?.();
      })
      .catch(() => {
        setPhase("open");
        setError(s("watch.saveFailed"));
      });
  };

  if (phase === "saved" || phase === "declined") {
    return (
      <Arrive small>
        <View testID={`watch-confirm-${phase}`} accessible accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2], paddingVertical: space[1] }}>
          <Icon name={phase === "saved" ? "check-circle" : "info"} size={18} color={phase === "saved" ? C.hero : C.inkSoft} />
          <View style={{ flex: 1, gap: 2 }}>
            {phase === "saved" && (
              <T step="small" weight="semibold">
                {draft.summary}
              </T>
            )}
            <T step="small" tone={C.inkSoft}>
              {phase === "saved" ? s("watch.saved") : s("watch.declined")}
            </T>
          </View>
        </View>
      </Arrive>
    );
  }

  return (
    <View testID="watch-confirm" style={{ borderRadius: radius.lg, backgroundColor: C.shell, paddingVertical: space[3], paddingHorizontal: space[4], gap: space[3], ...elevation.raised }}>
      <View accessible accessibilityLabel={`${s("watch.understood")}: ${draft.summary}`} style={{ gap: 2 }}>
        <T step="label" weight="medium" tone={C.inkSoft}>
          {s("watch.understood")}
        </T>
        <T step="body" weight="semibold" figures>
          {draft.summary}
        </T>
      </View>
      {error ? (
        <T step="small" tone={C.trough} accessibilityLiveRegion="polite">
          {error}
        </T>
      ) : null}
      {/* side by side, half the card each: never wrapped onto a second line in a narrow bubble */}
      <View style={{ flexDirection: "row", gap: space[2] }}>
        <Button
          label={phase === "saving" ? s("watch.starting") : s("watch.start")}
          disabled={phase === "saving"}
          onPress={start}
          style={HALF}
        />
        <Button label={s("watch.notThis")} tone="quiet" disabled={phase === "saving"} onPress={() => phase === "open" && setPhase("declined")} style={HALF} />
      </View>
    </View>
  );
}
