/**
 * Agent tab: one thread with the agent, newest at the bottom.
 * The agent's notes (GET /agent/feed) and the chat (GET /agent/chat) are
 * merged by time into the same thread. The composer sits above the tab bar
 * and rides up with the keyboard. If the chat endpoint is not there yet the
 * thread shows the notes only, with the composer switched off.
 */
import { useMemo, useRef, useState, type ComponentRef } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../api/client";
import { useChat, type ThreadMessage } from "../../api/chat";
import { usePolled } from "../../api/hooks";
import type { AgentMessage } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { AgentBubble, AlertBubble, TypingBubble, UserBubble } from "../../components/chat/Bubbles";
import { Composer } from "../../components/chat/Composer";
import { ConfirmDialog, useToast } from "../../components/overlays";
import { EmptyState } from "../../components/Positions";
import { LinkButton, T } from "../../components/primitives";
import { Loading } from "../../components/status";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, radius, space } from "../../theme/tokens";

type Item =
  | { kind: "alert"; key: string; at: number; m: AgentMessage }
  | { kind: "chat"; key: string; at: number; m: ThreadMessage }
  | { kind: "greeting"; key: string }
  | { kind: "typing"; key: string }
  | { kind: "loadError"; key: string; retry: () => void }
  | { kind: "quiet"; key: string };

const STARTERS = () => [s("chat.starter1"), s("chat.starter2"), s("chat.starter3"), s("chat.starter4")];
const time = (iso: string) => {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : 0;
};

export default function AgentTab() {
  const { userId } = useSession();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const feed = usePolled(userId && `feed:${userId}`, () => api.agentFeed({ limit: 50 }), 60_000);
  const chat = useChat(userId);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  // A plain list that follows the newest message while the reader is at the end
  // (lists that measure rows lazily clipped the newest one on iOS).
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const dragging = useRef(false);
  const atEnd = useRef(true);
  const settled = useRef(false);
  // only the reader's own scrolling moves them off the end, never content arriving
  const where = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!dragging.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atEnd.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 120;
  };
  const stick = () => {
    if (!atEnd.current) return;
    list.current?.scrollToEnd({ animated: settled.current });
    setTimeout(() => (settled.current = true), 400);
  };

  const sendNow = (q: string) => {
    atEnd.current = true;
    chat.send(q);
  };

  const chatMsgs = chat.phase === "ready" ? chat.messages : [];
  const hasChat = chatMsgs.length > 0;

  // oldest first; the list keeps itself pinned to the newest message (see stick below)
  const items = useMemo<Item[]>(() => {
    const alerts = (feed.data?.messages ?? [])
      .filter((m) => !m.dismissed_at && !gone.has(m.id))
      .map<Item>((m) => ({ kind: "alert", key: `a:${m.id}`, at: time(m.created_at), m }));
    const said = chatMsgs.map<Item>((m) => ({ kind: "chat", key: `c:${m.id}`, at: time(m.created_at), m }));
    const all: Item[] = [...alerts, ...said].sort((a, b) => (a as { at: number }).at - (b as { at: number }).at);
    if (chat.phase === "ready" && !hasChat) all.push({ kind: "greeting", key: "greeting" });
    if (chat.phase === "unavailable" && feed.data && alerts.length === 0) all.push({ kind: "quiet", key: "quiet" });
    if (chat.typing) all.push({ kind: "typing", key: "typing" });
    if (chat.phase === "error") all.push({ kind: "loadError", key: "loadError", retry: chat.reload });
    else if (chat.phase === "unavailable" && !feed.data && feed.error) all.push({ kind: "loadError", key: "loadError", retry: feed.refresh });
    return all;
  }, [feed.data, feed.error, feed.refresh, gone, chatMsgs, chat.phase, chat.typing, chat.reload, hasChat]);

  const dismiss = (id: string) => {
    setGone((g) => new Set(g).add(id));
    api.dismissMessage(id).catch(() => {
      setGone((g) => {
        const n = new Set(g);
        n.delete(id);
        return n;
      });
      toast({ text: s("err.generic"), icon: "info", tone: "plain" });
    });
  };
  const openMarket = (market: string) => router.push({ pathname: "/market/[symbol]", params: { symbol: market } });

  const render = ({ item }: { item: Item }) => {
    switch (item.kind) {
      case "alert":
        return <AlertBubble m={item.m} onOpen={openMarket} onDismiss={() => dismiss(item.m.id)} />;
      case "chat":
        return item.m.role === "user" ? (
          <UserBubble m={item.m} onRetry={item.m.state === "failed" ? () => chat.retry(item.m.id) : undefined} />
        ) : (
          <AgentBubble text={item.m.text} fresh={item.m.fresh} />
        );
      case "greeting":
        return <AgentBubble text={s("chat.greeting")} />;
      case "quiet":
        return <AgentBubble text={s("feed.empty")} />;
      case "typing":
        return <TypingBubble />;
      case "loadError":
        return (
          <View style={{ alignSelf: "center", alignItems: "center", gap: space[1] }}>
            <T step="small" tone={C.inkSoft}>
              {s("chat.loadFailed")}
            </T>
            <LinkButton label={s("chat.retry")} onPress={item.retry} />
          </View>
        );
    }
  };

  const loading = !!userId && chat.phase === "loading" && !feed.data;
  const note =
    chat.phase === "unavailable"
      ? s("chat.unavailable")
      : chat.limited
        ? s("chat.limit")
        : feed.data && !feed.data.agent_enabled
          ? s("feed.agentOff")
          : null;
  const chips = chat.phase !== "ready" || chat.typing || chat.limited ? [] : hasChat && chat.suggestions.length > 0 ? chat.suggestions : STARTERS();

  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }} testID="agent-chat">
      <View style={{ height: 56, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4] }}>
        <View style={{ width: 28, height: 28, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }} accessible={false}>
          <Icon name="agent" size={16} color={C.hero} />
        </View>
        <T step="subtitle" accessibilityRole="header" style={{ flex: 1 }}>
          {s("tab.agent")}
        </T>
        {userId && hasChat && (
          <Pressable
            testID="chat-clear"
            onPress={() => {
              setClearError(null);
              setConfirmClear(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={s("chat.clearLabel")}
            hitSlop={8}
            style={({ pressed }) => ({ height: 32, paddingHorizontal: space[3], borderRadius: radius.round, justifyContent: "center", backgroundColor: pressed ? C.sand : "transparent" })}
          >
            <T step="small" weight="medium" tone={C.inkSoft}>
              {s("chat.clear")}
            </T>
          </Pressable>
        )}
      </View>

      {!userId ? (
        <View style={{ paddingHorizontal: space[4] }}>
          <EmptyState line={s("chat.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
        </View>
      ) : loading ? (
        <Loading line={s("chat.loading")} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <ScrollView
            testID="chat-thread"
            ref={list}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            onScrollBeginDrag={() => (dragging.current = true)}
            onScrollEndDrag={where}
            onMomentumScrollEnd={(e) => {
              where(e);
              dragging.current = false;
            }}
            onContentSizeChange={stick}
            onLayout={stick}
            contentContainerStyle={{ paddingHorizontal: space[4], paddingVertical: space[3], gap: space[2], flexGrow: 1, justifyContent: "flex-end" }}
            style={{ flex: 1 }}
          >
            {items.map((item) => (
              <View key={item.key}>{render({ item })}</View>
            ))}
          </ScrollView>
          <Composer
            onSend={sendNow}
            disabled={chat.phase !== "ready" || chat.limited}
            busy={chat.typing}
            note={note}
            chips={chips}
            onChip={sendNow}
          />
        </KeyboardAvoidingView>
      )}

      <ConfirmDialog
        visible={confirmClear}
        title={s("chat.clearTitle")}
        body={s("chat.clearBody")}
        tone="trough"
        confirmLabel={s("chat.clearConfirm")}
        busyLabel={clearing ? s("chat.clearing") : null}
        error={clearError}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setClearing(true);
          setClearError(null);
          chat
            .clear()
            .then(() => setConfirmClear(false))
            .catch(() => setClearError(s("chat.clearFailed")))
            .finally(() => setClearing(false));
        }}
      />
    </View>
  );
}
