/**
 * Agent tab: GET /agent/feed, newest first, one card per note, each
 * dismissible in one tap (POST /agent/messages/:id/dismiss). Quiet by
 * default: normal moves never appear here.
 */
import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { api } from "../../api/client";
import { usePolled } from "../../api/hooks";
import { FeedMessage } from "../../components/AgentCards";
import { TabPage } from "../../components/controls";
import { useToast } from "../../components/overlays";
import { EmptyState } from "../../components/Positions";
import { LinkButton, T } from "../../components/primitives";
import { ErrorState, Loading } from "../../components/status";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, space } from "../../theme/tokens";

export default function AgentTab() {
  const { userId } = useSession();
  const toast = useToast();
  const [showDismissed, setShowDismissed] = useState(false);
  const feed = usePolled(userId && `feed:${userId}:${showDismissed}`, () => api.agentFeed({ includeDismissed: showDismissed }), 60_000);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const msgs = (feed.data?.messages ?? []).filter((m) => showDismissed || !gone.has(m.id));

  return (
    <TabPage title={s("tab.agent")} testID="agent-feed">
      {feed.data && !feed.data.agent_enabled && (
        <T step="small" weight="medium" tone={C.inkSoft} style={{ marginTop: space[2] }}>
          {s("feed.agentOff")}
        </T>
      )}
      {!userId ? (
        <EmptyState line={s("pos.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
      ) : feed.loading && !feed.data ? (
        <Loading line={s("feed.loading")} />
      ) : !feed.data ? (
        <ErrorState failure={feed.error} onRetry={feed.refresh} />
      ) : msgs.length === 0 ? (
        <EmptyState line={s("feed.empty")} />
      ) : (
        <View style={{ marginTop: space[3], gap: space[3] }}>
          {msgs.map((m) => (
            <FeedMessage
              key={m.id}
              m={m}
              onOpen={(market) => router.push({ pathname: "/market/[symbol]", params: { symbol: market } })}
              onDismiss={() => {
                setGone((g) => new Set(g).add(m.id));
                api.dismissMessage(m.id).catch(() => {
                  setGone((g) => {
                    const n = new Set(g);
                    n.delete(m.id);
                    return n;
                  });
                  toast({ text: s("err.generic"), icon: "info", tone: "plain" });
                });
              }}
            />
          ))}
        </View>
      )}
      {userId && feed.data && (
        <View style={{ marginTop: space[5] }}>
          <LinkButton label={showDismissed ? s("feed.hideDismissed") : s("feed.showDismissed")} onPress={() => setShowDismissed((v) => !v)} />
        </View>
      )}
    </TabPage>
  );
}
