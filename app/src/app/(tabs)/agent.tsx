/**
 * Agent tab: one thread with the agent, newest at the bottom.
 * The agent's notes (GET /agent/feed) and the chat (GET /agent/chat) are
 * merged by time into the same thread. The composer sits above the floating
 * tab bar and rides up with the keyboard frame by frame (keyboard-controller:
 * a sticky view for the composer, a chat scroll view that lifts the newest
 * message with it, all on the UI thread). Rows are memoised, so opening the
 * keyboard or typing re-renders no bubble. If the chat endpoint is not there yet the
 * thread shows the notes only, with the composer switched off.
 *
 * The feed comes from AgentFeedProvider (one poll for the whole app). Tapping a
 * note shows why it fired. Opened from a market's "Ask the agent" chip
 * (params market + ask), questions carry that market until the chip is cleared.
 *
 * An agent reply can carry small cards (a facts snapshot, a live position, a
 * market) and up to two buttons: open a market, open the order screen with
 * the agent's figures filled in (the trader still reviews and confirms), or
 * open a position's plan. "Write a plan" shows once per position in the
 * thread (chatThread.planHosts), on the position card when there is one.
 * After a reply, the chips above the field are the agent's own follow-up
 * questions; an empty thread starts with questions that fit the state of the
 * trader's position.
 *
 * Live versus past: alerts say when they were seen, answers with figures say
 * when they were written, and old messages are never rewritten. Position
 * cards are the live part. An alert superseded by a newer one of the same
 * kind, or about a closed position, shows as past; repeats are shown once.
 *
 * The tab never opens as a blank chat: the agent's overview (GET
 * /agent/overview, figures computed in code) is the agent's newest message
 * each time the tab comes into view: its headline in a bubble, up to three
 * items as cards and "What I'm watching". It is live (polled), placed at the
 * moment of the visit, so what is said after it follows below. With nothing
 * to say, no positions and nothing watched, the greeting shows instead. An
 * item's "ask" sends that question here; a missing route shows nothing.
 *
 * Watches: "Watch for something" in "What I'm watching" puts the cursor in
 * the field with the hint "Tell me if…"; what is sent next, or any message
 * that opens like "tell me if", "let me know when", "watch for", goes to
 * POST /watches/draft first. Understood: the trader's words and a card "Here
 * is what I understood" with "Confirm" / "Not now" (saved only on
 * "Confirm"). Not understood: the backend's note as the agent's answer, and
 * nothing is saved; a missing route or a failure sends the message to the
 * chat as usual. A chat reply can carry the same card (a `confirm_watch`
 * action).
 *
 * Calculators: with a position open, some suggestion chips ask a
 * calculator ("What if I close half?", "Compare leverage", "Stress test";
 * api/calc.ts), taking the place of questions they answer, so there are never
 * more chips than before. A chip's table (POST /agent/calc, worked out in
 * code) arrives as the agent's answer, a small table (chat/CalcCard); a
 * missing route or a failure asks the chat the same question. A chat reply
 * that used a calculator carries the same table as a card.
 *
 * Plans: a position card with a plan offers "Challenge my plan" once per
 * position (chatThread.challengeHosts): it asks the agent what the plan does
 * not say, about that position. A reply can carry "Turn this into a plan"
 * (a write_plan action with a draft): it opens the plan sheet here filled in
 * with the draft; nothing is saved until the trader saves it there.
 *
 * The header's "…" menu holds "Clear conversation" (chat only: alerts, plans
 * and saved notes stay). A "jump to latest" button appears when the reader
 * has scrolled up.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from "react-native";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { KeyboardChatScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../api/client";
import { calcChips, runCalc, withCalcChips, type CalcChip } from "../../api/calc";
import { prepareQuestion, useChat, type ThreadMessage } from "../../api/chat";
import { planMarket, type CalcResult, type ChatAction, type PlanDraft } from "../../api/chatContent";
import { alertStates, challengeHosts, clockTime, hasFigures, planHosts, starterKeys, type AlertState } from "../../api/chatThread";
import type { Overview, OverviewAction } from "../../api/overview";
import { draftWatch, looksLikeWatch, type WatchDraft } from "../../api/watches";
import type { AgentMessage } from "../../api/types";
import { Icon } from "../../brand/Icon";
import { OverviewCards, useNotable, useOverview } from "../../components/AgentBrief";
import type { Notable } from "../../api/notable";
import { AlertDetailSheet } from "../../components/chat/AlertDetail";
import { AgentBubble, AlertBubble, TypingBubble, UserBubble } from "../../components/chat/Bubbles";
import { CalcCard } from "../../components/chat/CalcCard";
import { Composer } from "../../components/chat/Composer";
import { useTabBarSpace } from "../../components/TabBar";
import { WatchConfirm } from "../../components/WatchConfirm";
import { ReplyActions, ReplyCards, type ActionHandlers } from "../../components/chat/ReplyExtras";
import { ConfirmDialog, useToast } from "../../components/overlays";
import { EmptyState } from "../../components/Positions";
import { ThesisSheet, type PlanTarget } from "../../components/ThesisSheet";
import { LinkButton, T } from "../../components/primitives";
import { Loading } from "../../components/status";
import { Arrive, haptic, PressableScale } from "../../lib/motion";
import { draftOrderParams } from "../../lib/orderPrefill";
import { useAccount } from "../../session/AccountProvider";
import { useAgentFeed } from "../../session/AgentFeedProvider";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, elevation, radius, space } from "../../theme/tokens";

type Item =
  | { kind: "alert"; key: string; at: number; m: AgentMessage; state: AlertState }
  | { kind: "chat"; key: string; at: number; m: ThreadMessage; plans: string; challenges: string; drafts: string }
  | { kind: "calcAsk"; key: string; at: number; m: ThreadMessage }
  | { kind: "calcResult"; key: string; at: number; c: CalcResult }
  | { kind: "greeting"; key: string }
  | { kind: "overview"; key: string; at: number; o: Overview; notable: Notable | null }
  | { kind: "typing"; key: string }
  | { kind: "watchAsk"; key: string; at: number; m: ThreadMessage }
  | { kind: "watchDraft"; key: string; at: number; id: string; draft: WatchDraft }
  | { kind: "watchNote"; key: string; at: number; note: string }
  | { kind: "loadError"; key: string; retry: () => void }
  | { kind: "quiet"; key: string };

// Every starter is answerable from what the agent has: positions, plans, price,
// funding, liquidation distance, top traders and the market's move history. It
// has no news source, so nothing asks why a market moved. They follow the state
// of the newest open position (near liquidation, no plan, a plan) or, with none
// open, ask about markets.
const STARTERS = (p: Parameters<typeof starterKeys>[0]) => starterKeys(p).map((k) => s(k as Parameters<typeof s>[0]));
/** Opened from a market: questions about that market (the first two only when it is held). */
const MARKET_STARTERS = (market: string, held: boolean) => [
  ...(held ? [s("chat.mStarterPlan", { market }), s("chat.mStarterLiq", { market })] : []),
  s("chat.starter4", { market }),
  s("chat.mStarterFunding", { market }),
];
/** At most this many chips after a reply (the agent gives up to three). */
const MAX_CHIPS_AFTER = 3;
/** Ready questions already sent, by ask key: each is sent once, even if this screen mounts again. */
const sentAsks = new Set<string>();
const time = (iso: string) => {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : 0;
};

/** What a row can do; one stable object for the screen's life, so memoised rows never re-render for a new callback. */
type RowActions = {
  detail: (m: AgentMessage) => void;
  writePlan: (positionId: string, market: string) => void;
  challenge: (positionId: string, market: string) => void;
  dismiss: (id: string) => void;
  retry: (id: string) => void;
  openMarket: (market: string) => void;
  handlersFor: (m: ThreadMessage) => ActionHandlers;
  overviewAction: (a: OverviewAction) => void;
  watchFor: () => void;
};

/** Same row: same key and the same message object (a poll that returns the same thread keeps every bubble as it is). */
const sameRow = (a: { item: Item; on: RowActions }, b: { item: Item; on: RowActions }) => {
  if (a.on !== b.on) return false;
  if (a.item === b.item) return true;
  if (a.item.key !== b.item.key || a.item.kind !== b.item.kind) return false;
  if (a.item.kind === "alert" && b.item.kind === "alert") return a.item.m === b.item.m && a.item.state === b.item.state;
  if (a.item.kind === "chat" && b.item.kind === "chat") return a.item.m === b.item.m && a.item.plans === b.item.plans && a.item.challenges === b.item.challenges && a.item.drafts === b.item.drafts;
  if (a.item.kind === "calcAsk" && b.item.kind === "calcAsk") return a.item.m === b.item.m;
  if (a.item.kind === "calcResult" && b.item.kind === "calcResult") return a.item.c === b.item.c;
  if (a.item.kind === "loadError" && b.item.kind === "loadError") return a.item.retry === b.item.retry;
  if (a.item.kind === "overview" && b.item.kind === "overview") return a.item.o === b.item.o && a.item.notable === b.item.notable;
  if (a.item.kind === "watchAsk" && b.item.kind === "watchAsk") return a.item.m === b.item.m;
  if (a.item.kind === "watchDraft" && b.item.kind === "watchDraft") return a.item.draft === b.item.draft;
  if (a.item.kind === "watchNote" && b.item.kind === "watchNote") return a.item.note === b.item.note;
  return true;
};

const ThreadRow = memo(function ThreadRow({ item, on }: { item: Item; on: RowActions }) {
  switch (item.kind) {
    case "alert":
      return <AlertBubble m={item.m} state={item.state} onPress={() => on.detail(item.m)} onOpen={on.openMarket} onDismiss={() => on.dismiss(item.m.id)} />;
    case "chat": {
      if (item.m.role === "user") return <UserBubble m={item.m} onRetry={item.m.state === "failed" ? () => on.retry(item.m.id) : undefined} />;
      // a reply with a drafted plan for a position offers that, not a blank "Write a plan" too
      const drafted = new Set(item.m.actions.flatMap((a) => (a.type === "write_plan" && a.draft ? [a.position_id] : [])));
      const planFor = item.plans ? item.plans.split("|").filter((id) => !drafted.has(id)) : [];
      const challengeFor = item.challenges ? item.challenges.split("|") : [];
      // a drafted plan shows while its position is open (known from the row's own data, so the memoised row redraws)
      const base = on.handlersFor(item.m);
      const handlers: ActionHandlers = { can: (a) => (a.type === "write_plan" && a.draft ? item.drafts.split("|").includes(a.position_id) : base.can(a)), run: base.run };
      // the words are a snapshot: an answer with figures says when it was written (a facts or calculator card carries its own time)
      const stamp = hasFigures(item.m.text) && !item.m.cards.some((c) => c.type === "facts" || c.type === "calc") ? clockTime(item.m.created_at) : "";
      // a watch the agent understood from the conversation: confirmed on its own card, never a pill
      const toConfirm = item.m.actions.find((a) => a.type === "confirm_watch");
      return (
        <AgentBubble
          text={item.m.text}
          fresh={item.m.fresh}
          stamp={stamp ? s("chat.asOf", { time: stamp }) : null}
          footer={
            item.m.cards.length > 0 || item.m.actions.length > 0 ? (
              <>
                <ReplyCards
                  cards={item.m.cards}
                  fresh={item.m.fresh}
                  onOpenMarket={on.openMarket}
                  planFor={planFor}
                  onWritePlan={on.writePlan}
                  challengeFor={challengeFor}
                  onChallenge={on.challenge}
                />
                <ReplyActions actions={item.m.actions} fresh={item.m.fresh} startIndex={item.m.cards.length} handlers={handlers} planFor={planFor} cards={item.m.cards} />
                {toConfirm?.type === "confirm_watch" && <WatchConfirm id={`c:${item.m.id}`} draft={toConfirm.watch} />}
              </>
            ) : undefined
          }
        />
      );
    }
    case "calcAsk":
      return <UserBubble m={item.m} />;
    case "calcResult":
      return (
        <AgentBubble
          text=""
          footer={
            <Arrive small>
              <CalcCard c={item.c} />
            </Arrive>
          }
        />
      );
    case "greeting":
      return <AgentBubble text={s("chat.greeting")} />;
    case "overview":
      return <AgentBubble text={item.o.headline} footer={<OverviewCards overview={item.o} notable={item.notable} onAction={on.overviewAction} onWatchFor={on.watchFor} />} />;
    case "watchAsk":
      return <UserBubble m={item.m} />;
    case "watchDraft":
      return <AgentBubble text="" footer={<WatchConfirm id={item.id} draft={item.draft} />} />;
    case "watchNote":
      return <AgentBubble text={item.note} />;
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
}, sameRow);

export default function AgentTab() {
  const { userId } = useSession();
  const insets = useSafeAreaInsets();
  // the floating tab bar covers this much of the bottom; the composer's dock runs under it
  const barSpace = useTabBarSpace();
  const toast = useToast();
  const { feed } = useAgentFeed();
  const chat = useChat(userId);
  const account = useAccount();
  const open = account.open;
  // null while the positions are not known yet: nothing is called closed then
  const openKnown = account.portfolio.data ? open : null;
  const [detail, setDetail] = useState<AgentMessage | null>(null);
  // "Ask the agent" on a market screen: questions carry that market until cleared
  // `q`: a ready question (from a market's Pulse card), sent once as soon as the chat can take it
  const params = useLocalSearchParams<{ market?: string; ask?: string; q?: string }>();
  const askKey = typeof params.ask === "string" ? params.ask : null;
  const askMarket = typeof params.market === "string" && params.market ? params.market : null;
  // each ask has its own key, so clearing one does not hide the next
  const [clearedAsk, setClearedAsk] = useState<string | null>(null);
  const about = askKey && askMarket && clearedAsk !== askKey ? askMarket : null;
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [confirmClear, setConfirmClear] = useState(false);
  const [menu, setMenu] = useState(false);
  // the reader has scrolled up from the newest message: offer a way back
  const [away, setAway] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  // the overview sits at the moment of this visit: what is said after it follows below
  const overview = useOverview();
  // "Worth understanding", under the overview's cards
  const notable = useNotable();
  const [visitAt, setVisitAt] = useState(() => Date.now());
  // watches asked for here: the trader's words, then (once understood) the card to confirm; kept for this screen's life
  const [watchTurns, setWatchTurns] = useState<{ id: string; at: number; m: ThreadMessage; draft: WatchDraft | null; note: string | null }[]>([]);
  // "Watch for something" was tapped: the next message is a watch to draft, whatever its first words
  const [watchMode, setWatchMode] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [drafting, setDrafting] = useState(false);
  // calculator chips asked here: the question, then (once worked out) its table; kept for this screen's life
  const [calcTurns, setCalcTurns] = useState<{ id: string; at: number; m: ThreadMessage; c: CalcResult | null }[]>([]);
  const [calcBusy, setCalcBusy] = useState(false);
  // "Turn this into a plan": the plan sheet, filled in with the draft
  const [planSheet, setPlanSheet] = useState<{ target: PlanTarget; mode: "new" | "edit"; draft: PlanDraft } | null>(null);
  useFocusEffect(useCallback(() => setVisitAt(Date.now()), []));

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
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const far = contentSize.height - (contentOffset.y + layoutMeasurement.height) > 240;
    setAway((a) => (a === far ? a : far));
  };
  const jumpToLatest = () => {
    atEnd.current = true;
    setAway(false);
    list.current?.scrollToEnd({ animated: true });
  };
  const stick = () => {
    if (!atEnd.current) return;
    list.current?.scrollToEnd({ animated: settled.current });
    setTimeout(() => (settled.current = true), 400);
  };

  // once a question has gone out about the market the screen was opened for, its starters give way to the agent's suggestions
  const [askUsed, setAskUsed] = useState<string | null>(null);
  const send = chat.send;
  // straight to the chat (chips, an overview item's question)
  const sendChat = useCallback(
    (q: string) => {
      atEnd.current = true;
      setWatchMode(false);
      if (about) setAskUsed(askKey);
      send(q, about ?? undefined);
    },
    [about, askKey, send],
  );
  // a request to be told about something goes to the draft first: understood, the card to confirm; not understood, the
  // backend's note and nothing saved; no route or a failure: the chat as usual
  const askDraft = useCallback(
    (text: string) => {
      const id = `w-${Date.now()}`;
      const m: ThreadMessage = { id, role: "user", text, created_at: new Date().toISOString(), generator: null, position_id: null, cards: [], actions: [], state: "sending" };
      setWatchTurns((ts) => [...ts, { id, at: Date.now(), m, draft: null, note: null }]);
      setDrafting(true);
      const settle = (draft: WatchDraft | null, note: string | null) =>
        setWatchTurns((ts) => ts.map((x) => (x.id === id ? { ...x, m: { ...x.m, state: undefined }, draft, note } : x)));
      draftWatch(text)
        .then((a) => (a.understood && a.watch ? settle(a.watch, null) : settle(null, a.note ?? s("watch.notUnderstood"))))
        .catch(() => {
          setWatchTurns((ts) => ts.filter((x) => x.id !== id));
          sendChat(text);
        })
        .finally(() => setDrafting(false));
    },
    [sendChat],
  );
  // stable while the ask is the same, so the memoised composer does not re-render on every poll
  const sendNow = useCallback(
    (q: string) => {
      const text = q.trim();
      if (!text) return;
      atEnd.current = true;
      if (watchMode || looksLikeWatch(text)) {
        setWatchMode(false);
        askDraft(text);
        return;
      }
      sendChat(text);
    },
    [watchMode, askDraft, sendChat],
  );
  const endWatchMode = useCallback(() => setWatchMode(false), []);
  const askQ = typeof params.q === "string" && params.q.trim() ? params.q.trim() : null;
  const canAsk = chat.phase === "ready" && !chat.limited && !chat.typing && !drafting && !calcBusy;
  useEffect(() => {
    if (!askKey || !askQ || !canAsk || sentAsks.has(askKey)) return;
    sentAsks.add(askKey);
    atEnd.current = true;
    send(askQ, askMarket ?? undefined);
  }, [askKey, askQ, askMarket, canAsk, send]);

  // one array per change of the thread, so the merged list below is not rebuilt (and no row re-rendered) on unrelated renders
  const chatMsgs = useMemo(() => (chat.phase === "ready" ? chat.messages : []), [chat.phase, chat.messages]);
  const hasChat = chatMsgs.length > 0;

  // oldest first; the list keeps itself pinned to the newest message (see stick below)
  const items = useMemo<Item[]>(() => {
    const { shown, state } = alertStates((feed.data?.messages ?? []).filter((m) => !m.dismissed_at && !gone.has(m.id)), openKnown);
    const alerts = shown.map<Item>((m) => ({ kind: "alert", key: `a:${m.id}`, at: time(m.created_at), m, state: state.get(m.id) ?? "current" }));
    const hosts = planHosts(chatMsgs, openKnown);
    const challenged = challengeHosts(chatMsgs, openKnown);
    const said = chatMsgs.map<Item>((m) => ({
      kind: "chat",
      key: `c:${m.id}`,
      at: time(m.created_at),
      m,
      plans: (hosts.get(m.id) ?? []).join("|"),
      challenges: (challenged.get(m.id) ?? []).join("|"),
      // drafted plans whose position is open: the row redraws when that becomes known
      drafts: m.actions.flatMap((a) => (a.type === "write_plan" && a.draft && openKnown?.some((p) => p.id === a.position_id) ? [a.position_id] : [])).join("|"),
    }));
    const watched = watchTurns.flatMap<Item>((w) => [
      { kind: "watchAsk", key: `wa:${w.id}`, at: w.at, m: w.m },
      ...(w.draft ? [{ kind: "watchDraft" as const, key: `wd:${w.id}`, at: w.at + 1, id: w.id, draft: w.draft }] : []),
      ...(w.note ? [{ kind: "watchNote" as const, key: `wn:${w.id}`, at: w.at + 1, note: w.note }] : []),
    ]);
    const calced = calcTurns.flatMap<Item>((k) => [
      { kind: "calcAsk", key: `ka:${k.id}`, at: k.at, m: k.m },
      ...(k.c ? [{ kind: "calcResult" as const, key: `kr:${k.id}`, at: k.at + 1, c: k.c }] : []),
    ]);
    const all: Item[] = [...alerts, ...said, ...watched, ...calced].sort((a, b) => (a as { at: number }).at - (b as { at: number }).at);
    // the overview has something to show: a finding, positions to be quiet about, a list of what is watched, notable markets
    const o = overview.data;
    const n = notable.data;
    const showOverview = !!o && (!o.quiet || o.watching.length > 0 || (openKnown?.length ?? 0) > 0 || (n?.items.length ?? 0) > 0);
    if (o && showOverview) {
      all.push({ kind: "overview", key: "overview", at: visitAt, o, notable: n });
      all.sort((a, b) => (a as { at: number }).at - (b as { at: number }).at);
    } else if (chat.phase === "ready" && !hasChat) all.push({ kind: "greeting", key: "greeting" });
    if (chat.phase === "unavailable" && feed.data && alerts.length === 0) all.push({ kind: "quiet", key: "quiet" });
    if (chat.typing || drafting || calcBusy) all.push({ kind: "typing", key: "typing" });
    if (chat.phase === "error") all.push({ kind: "loadError", key: "loadError", retry: chat.reload });
    else if (chat.phase === "unavailable" && !feed.data && feed.error) all.push({ kind: "loadError", key: "loadError", retry: feed.refresh });
    return all;
  }, [feed.data, feed.error, feed.refresh, gone, chatMsgs, chat.phase, chat.typing, chat.reload, hasChat, openKnown, overview.data, notable.data, visitAt, watchTurns, drafting, calcTurns, calcBusy]);

  const dismiss = (id: string) => {
    setGone((g) => new Set(g).add(id));
    api.dismissMessage(id).then(() => feed.refresh()).catch(() => {
      setGone((g) => {
        const n = new Set(g);
        n.delete(id);
        return n;
      });
      toast({ text: s("err.generic"), icon: "info", tone: "plain" });
    });
  };
  const openMarket = (market: string) => router.push({ pathname: "/market/[symbol]", params: { symbol: market } });

  // the buttons under a reply; a plan needs to know its market (from the reply's own cards or the open positions)
  const handlersFor = (m: ThreadMessage): ActionHandlers => ({
    can: (a: ChatAction) =>
      a.type !== "confirm_watch" && (a.type !== "write_plan" || (a.draft ? open.some((p) => p.id === a.position_id) : planMarket(a, m.cards, open) !== null)),
    run: (a: ChatAction) => {
      if (a.type === "open_market") openMarket(a.symbol);
      else if (a.type === "draft_order") router.push({ pathname: "/order/[symbol]", params: draftOrderParams(a) as { symbol: string } });
      else if (a.type === "write_plan" && a.draft) {
        // the plan sheet, filled in; saved only from the sheet
        const p = open.find((x) => x.id === a.position_id);
        if (p) setPlanSheet({ target: { id: p.id, market: p.market, side: p.side, entry_price: p.entry_price }, mode: p.has_thesis ? "edit" : "new", draft: a.draft });
      } else if (a.type === "write_plan") {
        const market = planMarket(a, m.cards, open);
        if (market) router.push({ pathname: "/market/[symbol]", params: { symbol: market, plan: a.position_id } });
      }
    },
  });

  // rows call through a ref, so their callbacks stay the same object and memo holds
  const latest = useRef<RowActions | null>(null);
  const writePlan = (positionId: string, market: string) => router.push({ pathname: "/market/[symbol]", params: { symbol: market, plan: positionId } });
  // "Challenge my plan": asked about that position (the request carries it)
  const challenge = (positionId: string, market: string) => {
    if (!canAsk) return;
    const q = s("chat.challengeQ", { market });
    prepareQuestion(q, market, { position_id: positionId });
    atEnd.current = true;
    setWatchMode(false);
    send(q, market);
  };
  // an item's question is asked here; a market opens
  const overviewAction = (a: OverviewAction) => {
    if (a.type === "open_market") openMarket(a.symbol);
    else if (canAsk) sendChat(a.prompt);
  };
  // "Watch for something": the cursor in the field, with the hint "Tell me if…"
  const watchFor = () => {
    setWatchMode(true);
    setFocusSignal((n) => n + 1);
  };
  const actionsNow: RowActions = { detail: setDetail, dismiss, retry: chat.retry, openMarket, handlersFor, writePlan, challenge, overviewAction, watchFor };
  useLayoutEffect(() => {
    latest.current = actionsNow;
  });
  const rowActions = useMemo<RowActions>(
    () => ({
      detail: (m) => latest.current?.detail(m),
      writePlan: (id, market) => latest.current?.writePlan(id, market),
      challenge: (id, market) => latest.current?.challenge(id, market),
      dismiss: (id) => latest.current?.dismiss(id),
      retry: (id) => latest.current?.retry(id),
      openMarket: (market) => latest.current?.openMarket(market),
      // read when used: on the thread's first render the screen's handlers are not set yet, and a memoised row would keep a "no"
      handlersFor: (m) => ({
        can: (a) => (latest.current ? latest.current.handlersFor(m).can(a) : a.type !== "confirm_watch"),
        run: (a) => latest.current?.handlersFor(m).run(a),
      }),
      overviewAction: (a) => latest.current?.overviewAction(a),
      watchFor: () => latest.current?.watchFor(),
    }),
    [],
  );

  const loading = !!userId && chat.phase === "loading" && !feed.data;
  const note =
    chat.phase === "unavailable"
      ? s("chat.unavailable")
      : chat.limited
        ? s("chat.limit")
        : feed.data && !feed.data.agent_enabled
          ? s("feed.agentOff")
          : null;
  // a fresh ask from a market: that market's starters; then the agent's own follow-ups; an empty thread: the starters
  const heldAbout = !!about && open.some((p) => p.market === about);
  // the calculators, for the position the screen is about (else the newest one)
  const calcFor = (about ? open.find((p) => p.market === about) : null) ?? open[0] ?? null;
  const calcs = useMemo(() => calcChips(calcFor, open.length, (k) => s(k)), [calcFor, open.length]);
  const [ranCalc, setRanCalc] = useState<Set<string>>(new Set());
  const chips = useMemo(() => {
    if (chat.phase !== "ready" || chat.typing || chat.limited || drafting || calcBusy) return [];
    // a calculator takes the place of a question it answers, never adds a chip; one asked already gives its place back
    const fresh = calcs.filter((c) => !ranCalc.has(c.question));
    if (about && askUsed !== askKey && !askQ) {
      const m = MARKET_STARTERS(about, heldAbout);
      return heldAbout ? withCalcChips(m, fresh, [s("chat.starter4", { market: about }), s("chat.mStarterFunding", { market: about })], m.length) : m;
    }
    // after a reply: the agent's questions first; a calculator not asked yet fills an empty place
    if (hasChat) return chat.suggestions.length > 0 ? withCalcChips(chat.suggestions, fresh, [], MAX_CHIPS_AFTER) : [];
    const first = STARTERS(open[0] ?? null);
    return withCalcChips(first, fresh, [s("chat.sMove1"), s("chat.sFundingCost")], first.length);
  }, [chat.phase, chat.typing, chat.limited, drafting, calcBusy, about, askUsed, askKey, askQ, heldAbout, hasChat, chat.suggestions, open, calcs, ranCalc]);

  // a calculator chip: its table straight from the calculator; no route or a failure asks the chat instead
  const askCalc = (c: CalcChip) => {
    const id = `k-${Date.now()}`;
    const m: ThreadMessage = { id, role: "user", text: c.question, created_at: new Date().toISOString(), generator: null, position_id: c.position_id, cards: [], actions: [] };
    atEnd.current = true;
    setWatchMode(false);
    if (about) setAskUsed(askKey);
    setRanCalc((r) => new Set(r).add(c.question));
    setCalcTurns((ts) => [...ts, { id, at: Date.now(), m, c: null }]);
    setCalcBusy(true);
    runCalc(c.request)
      .then((res) => setCalcTurns((ts) => ts.map((x) => (x.id === id ? { ...x, c: res } : x))))
      .catch(() => {
        setCalcTurns((ts) => ts.filter((x) => x.id !== id));
        prepareQuestion(c.question, c.market, { position_id: c.position_id });
        send(c.question, c.market);
      })
      .finally(() => setCalcBusy(false));
  };
  const latestAskCalc = useRef<((c: CalcChip) => void) | null>(null);
  useLayoutEffect(() => {
    latestAskCalc.current = askCalc;
  });
  // stable while the chips are the same, so the memoised composer does not re-render
  const pickChip = useCallback(
    (q: string) => {
      const c = calcs.find((x) => x.question === q);
      if (c) latestAskCalc.current?.(c);
      else sendChat(q);
    },
    [calcs, sendChat],
  );

  return (
    <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top }} testID="agent-chat">
      <Arrive style={{ height: 56, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4] }}>
        <View style={{ width: 28, height: 28, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }} accessible={false}>
          <Icon name="agent" size={16} color={C.hero} />
        </View>
        <T step="subtitle" accessibilityRole="header" style={{ flex: 1 }}>
          {s("tab.agent")}
        </T>
        {userId && hasChat && (
          <PressableScale
            testID="chat-menu"
            onPress={() => setMenu(true)}
            accessibilityRole="button"
            accessibilityLabel={s("chat.moreLabel")}
            accessibilityState={{ expanded: menu }}
            style={(st) => ({ width: 44, height: 44, marginRight: -space[2], borderRadius: radius.round, alignItems: "center", justifyContent: "center", backgroundColor: st.pressed || st.hovered || menu ? C.sand : "transparent" }) as ViewStyle}
          >
            <Ellipsis size={22} color={C.ink} strokeWidth={2} />
          </PressableScale>
        )}
      </Arrive>

      {!userId ? (
        <View style={{ paddingHorizontal: space[4] }}>
          <EmptyState line={s("chat.signedOut")} action={s("acct.signIn")} onAction={() => router.push("/welcome")} />
        </View>
      ) : loading ? (
        <Loading line={s("chat.loading")} />
      ) : (
        // the thread fades in once (no rise: the composer must not move under the keyboard)
        <Arrive lift={0} index={1} style={{ flex: 1 }}>
          {/*
            The thread lifts its content by exactly as much as the composer moves (keyboard height less the tab bar's
            space, which the keyboard covers), so the newest message stays just above the field all the way up and down.
            Both run off the keyboard's frame on the UI thread: no layout pass per frame.
          */}
          <KeyboardChatScrollView
            testID="chat-thread"
            ref={list}
            offset={barSpace}
            keyboardLiftBehavior="always"
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            onScroll={onScroll}
            scrollEventThrottle={100}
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
              <View key={item.key}>
                <ThreadRow item={item} on={rowActions} />
              </View>
            ))}
          </KeyboardChatScrollView>
          {/* the composer (and the market chip over it) sits on the keyboard: a transform, never a relayout */}
          <KeyboardStickyView offset={{ closed: 0, opened: barSpace }}>
          {away && hasChat && (
            <View style={{ position: "absolute", top: -56, right: space[4] }} pointerEvents="box-none">
              <Arrive small>
                <PressableScale
                  testID="chat-jump"
                  onPress={jumpToLatest}
                  accessibilityRole="button"
                  accessibilityLabel={s("chat.jumpLatest")}
                  lift={elevation.floating}
                  style={(st) => ({ width: 44, height: 44, borderRadius: radius.round, alignItems: "center", justifyContent: "center", backgroundColor: st.pressed || st.hovered ? C.sand : C.shell, borderWidth: 1, borderColor: C.sand }) as ViewStyle}
                >
                  <Icon name="arrow-down" size={20} color={C.ink} />
                </PressableScale>
              </Arrive>
            </View>
          )}
          {about && chat.phase === "ready" && (
            <Arrive small style={{ flexDirection: "row", paddingHorizontal: space[4], paddingTop: space[2] }}>
              <PressableScale
                testID="chat-about"
                onPress={() => setClearedAsk(askKey)}
                accessibilityRole="button"
                accessibilityLabel={s("chat.aboutClear", { market: about })}
                hitSlop={6}
                style={(st) => ({ flexDirection: "row", alignItems: "center", gap: space[1], height: 32, paddingLeft: space[3], paddingRight: space[2], borderRadius: radius.round, backgroundColor: st.pressed || st.hovered ? C.stone : C.sand }) as ViewStyle}
              >
                <T step="small" weight="medium">
                  {s("chat.about", { market: about })}
                </T>
                <Icon name="close" size={14} color={C.inkSoft} />
              </PressableScale>
            </Arrive>
          )}
          <Composer
            onSend={sendNow}
            disabled={chat.phase !== "ready" || chat.limited}
            busy={chat.typing || drafting || calcBusy}
            note={note}
            placeholder={watchMode ? s("watch.placeholder") : about ? s("chat.placeholderAbout", { market: about }) : s("chat.placeholder")}
            chips={chips}
            onChip={pickChip}
            bottomInset={barSpace}
            focusSignal={focusSignal}
            onBlurEmpty={endWatchMode}
          />
          </KeyboardStickyView>
        </Arrive>
      )}

      {menu && (
        <View style={StyleSheet.absoluteFill} testID="chat-menu-sheet">
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenu(false)} accessibilityLabel={s("btn.cancel")} />
          <Arrive
            small
            style={{ position: "absolute", top: insets.top + 52, right: space[4], minWidth: 220, paddingVertical: space[1], borderRadius: radius.md, backgroundColor: C.shell, ...elevation.overlay }}
          >
            <PressableScale
              testID="chat-clear"
              onPress={() => {
                setMenu(false);
                setClearError(null);
                setConfirmClear(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={s("chat.clearLabel")}
              style={(st) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[4], backgroundColor: st.pressed || st.hovered ? C.sand : "transparent" }) as ViewStyle}
            >
              <Icon name="delete" size={18} color={C.trough} />
              <T step="body" tone={C.trough}>
                {s("chat.clearMenu")}
              </T>
            </PressableScale>
          </Arrive>
        </View>
      )}

      {planSheet && (
        <ThesisSheet
          target={planSheet.target}
          mode={planSheet.mode}
          draft={planSheet.draft}
          onClose={() => setPlanSheet(null)}
          onSaved={() => {
            account.refresh();
            haptic.success();
            toast({ text: s("thesis.savedToast"), icon: "check", tone: "plain" });
          }}
        />
      )}

      <AlertDetailSheet
        m={detail}
        onClose={() => setDetail(null)}
        onOpenMarket={(market) => {
          setDetail(null);
          openMarket(market);
        }}
      />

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
            .then(() => {
              setConfirmClear(false);
              setWatchTurns([]);
              setCalcTurns([]);
              setRanCalc(new Set());
            })
            .catch(() => setClearError(s("chat.clearFailed")))
            .finally(() => setClearing(false));
        }}
      />
    </View>
  );
}
