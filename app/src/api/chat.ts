/**
 * Chat with the agent: GET, POST and DELETE /agent/chat, and the useChat hook
 * that keeps the thread on screen (optimistic user bubble, typing state,
 * per-message retry, the daily limit, and a quiet "not available" mode while
 * the endpoint does not exist yet).
 *
 * The calls themselves live in client.ts with the rest of the API.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { parseSuggestions, withContent, type ChatAction, type ChatCard } from "./chatContent";
import { api, toFailure, type ApiFailure } from "./client";

export type { ChatAction, ChatCard } from "./chatContent";

export type ChatRole = "user" | "assistant";

export type ChatMessage = {
  id: string;
  role: ChatRole;
  text: string;
  /** ISO time */
  created_at: string;
  generator: "llm" | "template" | null;
  position_id: string | null;
  /** small cards under an agent reply (markets, the trader's positions); empty when there are none */
  cards: ChatCard[];
  /** up to two buttons under an agent reply; empty when there are none */
  actions: ChatAction[];
};

export type ChatList = { messages: ChatMessage[] };
export type ChatSend = { message: string; market?: string; position_id?: string };
export type ChatReply = { user: ChatMessage; reply: ChatMessage; suggestions: string[] };

// cards, actions and suggestions are new in the contract: read defensively (see chatContent.ts)
export const chatApi = {
  list: (limit = 50): Promise<ChatList> =>
    api.chatList(limit).then((r) => {
      const ms = (r as { messages?: unknown }).messages;
      return { messages: Array.isArray(ms) ? ms.map((m) => withContent(m as ChatMessage)) : [] };
    }),
  send: (b: ChatSend): Promise<ChatReply> =>
    api.chatSend(b).then((r) => {
      const x = r as unknown as { user: ChatMessage; reply: ChatMessage; suggestions?: unknown };
      return { user: withContent(x.user), reply: withContent(x.reply), suggestions: parseSuggestions(x.suggestions) };
    }),
  clear: () => api.chatClear() as Promise<{ ok: true }>,
};

const status = (f: ApiFailure) => (f.kind === "http" ? f.status : 0);
const code = (f: ApiFailure) => (f.kind === "http" ? f.code : null);

/* ------------------------------------------------------------------ hook */

/** A message as the thread shows it: sent, waiting, or failed (with the text kept for a retry). */
export type ThreadMessage = ChatMessage & {
  state?: "sending" | "failed" | "limited";
  /** a reply that just arrived: the bubble animates in once */
  fresh?: boolean;
};

export type ChatState = {
  /** loading: first load; ready: chat works; unavailable: the endpoint is not there yet; error: could not load */
  phase: "loading" | "ready" | "unavailable" | "error";
  messages: ThreadMessage[];
  /** the agent is writing a reply */
  typing: boolean;
  /** the agent's own follow-up questions from its latest reply (up to three) */
  suggestions: string[];
  /** today's questions are used up */
  limited: boolean;
  /** `market`: the market the question is about (the chat API takes it as context) */
  send: (text: string, market?: string) => void;
  retry: (id: string) => void;
  clear: () => Promise<void>;
  reload: () => void;
};

let localSeq = 0;

export function useChat(userId: string | null): ChatState {
  const [phase, setPhase] = useState<ChatState["phase"]>("loading");
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [typing, setTyping] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [limited, setLimited] = useState(false);
  const busy = useRef(false);
  const gen = useRef(0);
  // the market each unsent question was about, so a retry keeps it
  const marketOf = useRef(new Map<string, string>());

  const load = useCallback(() => {
    if (!userId) return;
    const mine = ++gen.current;
    setPhase((p) => (p === "ready" ? p : "loading"));
    chatApi
      .list(50)
      .then((r) => {
        if (mine !== gen.current) return;
        setMessages(r.messages ?? []);
        setPhase("ready");
      })
      .catch((e) => {
        if (mine !== gen.current) return;
        const f = toFailure(e);
        setPhase(status(f) === 404 || status(f) === 405 ? "unavailable" : "error");
      });
  }, [userId]);

  useEffect(() => {
    gen.current++;
    busy.current = false;
    setMessages([]);
    setSuggestions([]);
    setTyping(false);
    setLimited(false);
    if (userId) load();
    else setPhase("loading");
  }, [userId, load]);

  const post = useCallback((localId: string, text: string) => {
    busy.current = true;
    setTyping(true);
    setSuggestions([]);
    const mine = gen.current;
    const market = marketOf.current.get(localId);
    chatApi
      .send(market ? { message: text, market } : { message: text })
      .then((r) => {
        if (mine !== gen.current) return;
        marketOf.current.delete(localId);
        setMessages((ms) => [...ms.filter((m) => m.id !== localId), r.user, { ...r.reply, fresh: true }]);
        setSuggestions(r.suggestions);
      })
      .catch((e) => {
        if (mine !== gen.current) return;
        const f = toFailure(e);
        if (status(f) === 429 && code(f) === "chat_limit") {
          setLimited(true);
          setMessages((ms) => ms.map((m) => (m.id === localId ? { ...m, state: "limited" } : m)));
        } else if (status(f) === 404 || status(f) === 405) {
          setPhase("unavailable");
          setMessages((ms) => ms.filter((m) => m.id !== localId));
        } else {
          setMessages((ms) => ms.map((m) => (m.id === localId ? { ...m, state: "failed" } : m)));
        }
      })
      .finally(() => {
        if (mine !== gen.current) return;
        busy.current = false;
        setTyping(false);
      });
  }, []);

  const send = useCallback(
    (raw: string, market?: string) => {
      const text = raw.trim().slice(0, 1000);
      if (!text || busy.current || limited || phase !== "ready") return;
      const id = `local-${++localSeq}`;
      if (market) marketOf.current.set(id, market);
      setMessages((ms) => [
        ...ms,
        { id, role: "user", text, created_at: new Date().toISOString(), generator: null, position_id: null, cards: [], actions: [], state: "sending" },
      ]);
      post(id, text);
    },
    [limited, phase, post],
  );

  const retry = useCallback(
    (id: string) => {
      if (busy.current || limited) return;
      const m = messages.find((x) => x.id === id);
      if (!m || m.state !== "failed") return;
      setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, state: "sending", created_at: new Date().toISOString() } : x)));
      post(id, m.text);
    },
    [messages, limited, post],
  );

  const clear = useCallback(async () => {
    await chatApi.clear();
    gen.current++;
    busy.current = false;
    setTyping(false);
    setMessages([]);
    setSuggestions([]);
  }, []);

  return { phase, messages, typing, suggestions, limited, send, retry, clear, reload: load };
}
