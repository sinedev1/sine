/**
 * From your agent: what the agent noticed, newest first, each dismissible in
 * one tap. STUB: built from GET /triggers until GET /agent/feed exists
 * (src/api/stubs.ts).
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { usePolled } from "../api/hooks";
import { agentFeed, dismissMessage } from "../api/stubs";
import { FeedMessage } from "../components/AgentCards";
import { Page } from "../components/controls";
import { Badge, LinkButton, T } from "../components/primitives";
import { EmptyState } from "../components/Positions";
import { ErrorState, Loading } from "../components/status";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";

export default function AgentFeed() {
  const { userId, settings } = useSession();
  const feed = usePolled(userId && `feed:${userId}`, agentFeed, 60_000);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [showDismissed, setShowDismissed] = useState(false);

  const msgs = (feed.data?.messages ?? []).map((m) => (gone.has(m.id) ? { ...m, dismissed: true } : m));
  const visible = msgs.filter((m) => showDismissed || !m.dismissed);

  return (
    <Page title={s("nav.agent")} line={s("feed.line")} testID="agent-feed">
      {feed.data?.stub && (
        <View style={{ flexDirection: "row", gap: space[2], alignItems: "flex-start", marginTop: space[4] }}>
          <Badge label={s("stub.badge")} />
          <T step="small" tone={C.inkSoft} style={{ flex: 1 }}>
            {s("feed.stubNote")}
          </T>
        </View>
      )}
      {settings && !settings.agent_enabled && (
        <T step="small" weight="medium" style={{ marginTop: space[4] }}>
          {s("feed.agentOff")}
        </T>
      )}
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : feed.loading && !feed.data ? (
        <Loading line={s("feed.loading")} />
      ) : !feed.data ? (
        <ErrorState failure={feed.error} onRetry={feed.refresh} />
      ) : visible.length === 0 ? (
        <EmptyState line={s("feed.empty")} />
      ) : (
        <View style={{ marginTop: space[4] }}>
          {visible.map((m) => (
            <FeedMessage
              key={m.id}
              m={m}
              onOpen={() => (m.market ? router.navigate(`/trade/${m.market}`) : undefined)}
              onDismiss={() => {
                setGone((g) => new Set(g).add(m.id));
                dismissMessage(m.id).catch(() => {});
              }}
            />
          ))}
        </View>
      )}
      {msgs.some((m) => m.dismissed) && (
        <View style={{ marginTop: space[4] }}>
          <LinkButton label={showDismissed ? s("feed.hideDismissed") : s("feed.showDismissed")} onPress={() => setShowDismissed((v) => !v)} />
        </View>
      )}
    </Page>
  );
}
