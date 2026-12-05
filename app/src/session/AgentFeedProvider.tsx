/**
 * The agent's notes (GET /agent/feed), polled once for the whole app while
 * signed in, so alerts are seen outside the Agent tab:
 * - `unread`: alerts newer than the last time the Agent tab was open (the
 *   time is kept on this device), shown as the tab's badge;
 * - a toast when a new note arrives while the trader is somewhere else;
 * - `latestFor(market)`: the newest note about one market (market screen).
 * The Agent tab reads the same feed; there is no second poll.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "expo-router";
import { api } from "../api/client";
import { messageMarket } from "../api/cards";
import { usePolled, type Remote } from "../api/hooks";
import type { AgentFeed, AgentMessage } from "../api/types";
import { useToast } from "../components/overlays";
import { getItem, setItem } from "../lib/storage";
import { t as s } from "../strings";
import { useSession } from "./SessionProvider";

const FEED_MS = 60_000;
const AGENT_PATH = "/agent";
const seenKey = (userId: string) => `agent.seen.${userId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
const time = (iso: string) => {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : 0;
};

type Ctx = {
  feed: Remote<AgentFeed>;
  /** notes not dismissed and newer than the last visit to the Agent tab */
  unread: number;
  /** the newest note (not dismissed) about this market, or null */
  latestFor: (market: string) => AgentMessage | null;
};

const FeedContext = createContext<Ctx | null>(null);

export function useAgentFeed(): Ctx {
  const c = useContext(FeedContext);
  if (!c) throw new Error("useAgentFeed outside AgentFeedProvider");
  return c;
}

export function AgentFeedProvider({ children }: { children: ReactNode }) {
  const { userId, status } = useSession();
  const key = status === "signedIn" && userId ? `feed:${userId}` : null;
  const feed = usePolled<AgentFeed>(key, () => api.agentFeed({ limit: 50 }), FEED_MS);
  const pathname = usePathname();
  const onAgent = pathname === AGENT_PATH;
  const toast = useToast();

  // the last time the Agent tab was open, per account; null until read from storage
  const [seen, setSeen] = useState<{ userId: string; at: number } | null>(null);
  const seenAt = seen && seen.userId === userId ? seen.at : null;
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    getItem(seenKey(userId)).then((v) => {
      if (!alive) return;
      const n = Number(v);
      // first run on this device: count from now, not every note ever written
      setSeen({ userId, at: v !== null && Number.isFinite(n) ? n : Date.now() });
    });
    return () => {
      alive = false;
    };
  }, [userId]);

  // alerts only: a close check-in is shown beside the close itself
  const messages = useMemo(() => (feed.data?.messages ?? []).filter((m) => !m.dismissed_at && m.type === "alert"), [feed.data]);

  // on the Agent tab everything there is counts as seen (again as new notes arrive)
  const seenReady = seenAt !== null;
  useEffect(() => {
    if (!onAgent || !seenReady || !userId) return;
    const now = Math.max(Date.now(), ...messages.map((m) => time(m.created_at)));
    // stored first, then counted as seen (unread is 0 on the tab anyway)
    void setItem(seenKey(userId), String(now)).then(() => setSeen({ userId, at: now }));
  }, [onAgent, seenReady, userId, messages]);

  // a toast for a note that arrives while the trader is elsewhere (never for the first load)
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!feed.data) {
      if (!key) known.current = null;
      return;
    }
    const ids = feed.data.messages.map((m) => m.id);
    if (known.current === null) {
      known.current = new Set(ids);
      return;
    }
    const fresh = messages.filter((m) => !known.current!.has(m.id) && (seenAt === null || time(m.created_at) > seenAt));
    ids.forEach((id) => known.current!.add(id));
    if (fresh.length === 0 || onAgent) return;
    const newest = fresh.reduce((a, b) => (time(b.created_at) > time(a.created_at) ? b : a));
    toast({
      text: fresh.length > 1 ? s("feed.toastMany", { n: fresh.length, title: newest.title }) : s("feed.toast", { title: newest.title }),
      icon: "agent",
      tone: "plain",
    });
    // only a new answer from the feed should toast
  }, [feed.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const unread = useMemo(
    () => (seenAt === null || onAgent ? 0 : messages.filter((m) => time(m.created_at) > seenAt).length),
    [messages, seenAt, onAgent],
  );

  const latestFor = useCallback(
    (market: string) => {
      let best: AgentMessage | null = null;
      for (const m of messages) if (messageMarket(m) === market && (!best || time(m.created_at) > time(best.created_at))) best = m;
      return best;
    },
    [messages],
  );

  const value = useMemo<Ctx>(() => ({ feed, unread, latestFor }), [feed, unread, latestFor]);
  return <FeedContext.Provider value={value}>{children}</FeedContext.Provider>;
}
