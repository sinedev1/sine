/**
 * Who is signed in, with which wallet, and their agent settings.
 *
 * Sign-in (either wallet): POST /auth/nonce -> the wallet signs the exact
 * message bytes -> POST /auth/verify -> bearer token, kept in secure storage
 * (localStorage on web) and handed to the API client.
 *
 * The Phantom module is loaded only when Phantom is used, so practice mode
 * never depends on it.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import bs58 from "bs58";
import { api, errorCode, setSessionToken, setUnauthorizedHandler } from "../api/client";
import type { HidePnl, Settings, SettingsUpdate } from "../api/types";
import { getJson, removeItem, setJson } from "../lib/storage";
import { utf8 } from "../wallet/phantomCore";
import { PracticeWallet } from "../wallet/practice";
import type { Wallet, WalletKind } from "../wallet/types";

const STORE = "session";
type StoredSession = { token: string; expires_at: string; wallet: string; kind: WalletKind; user_id: string };

export type SessionStatus = "restoring" | "signedOut" | "signedIn";

type Ctx = {
  status: SessionStatus;
  wallet: Wallet | null;
  userId: string | null;
  /** practice or phantom; null when signed out */
  kind: WalletKind | null;
  signIn: (kind: WalletKind) => Promise<void>;
  signOut: () => Promise<void>;
  settings: Settings | null;
  updateSettings: (u: SettingsUpdate) => Promise<void>;
  /** hide_pnl from settings ("show" while signed out or loading) */
  hide: HidePnl;
  /** one-tap reveal for this visit; hiding again clears it */
  revealed: boolean;
  setRevealed: (v: boolean) => void;
  /** signed out but chose to look around first */
  browsing: boolean;
  setBrowsing: (v: boolean) => void;
};

const SessionContext = createContext<Ctx | null>(null);

export function useSession(): Ctx {
  const c = useContext(SessionContext);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}

async function loadWallet(kind: WalletKind): Promise<Wallet | null> {
  if (kind === "practice") return PracticeWallet.load();
  const { PhantomWallet } = await import("../wallet/phantom");
  return PhantomWallet.restore();
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>("restoring");
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const settingsSeq = useRef(0);

  const clearLocal = useCallback(async () => {
    setSessionToken(null);
    await removeItem(STORE);
    setWallet(null);
    setUserId(null);
    setSettings(null);
    setRevealed(false);
    setStatus("signedOut");
  }, []);

  const loadSettings = useCallback(() => {
    const mine = ++settingsSeq.current;
    api
      .settings()
      .then((s) => mine === settingsSeq.current && setSettings(s))
      .catch(() => {});
  }, []);

  // restore the stored session
  useEffect(() => {
    setUnauthorizedHandler(() => void clearLocal());
    (async () => {
      const s = await getJson<StoredSession>(STORE);
      if (!s || Date.parse(s.expires_at) <= Date.now()) {
        await clearLocal();
        return;
      }
      setSessionToken(s.token);
      const w = await loadWallet(s.kind).catch(() => null);
      if (!w || w.address !== s.wallet) {
        await clearLocal();
        return;
      }
      try {
        await api.me();
      } catch (e) {
        // a 401 means the token is gone; anything else (offline) keeps the session
        if (errorCode(e) === "unauthorized" || errorCode(e) === "invalid_token") {
          await clearLocal();
          return;
        }
      }
      setWallet(w);
      setUserId(s.user_id);
      setStatus("signedIn");
      loadSettings();
    })();
    return () => setUnauthorizedHandler(null);
  }, [clearLocal, loadSettings]);

  const signIn = useCallback(
    async (kind: WalletKind) => {
      let w: Wallet;
      if (kind === "practice") w = await PracticeWallet.load();
      else {
        const { PhantomWallet } = await import("../wallet/phantom");
        w = (await PhantomWallet.restore()) ?? (await PhantomWallet.connect());
      }
      const n = await api.nonce(w.address);
      const sig = await w.signMessage(utf8(n.message));
      const session = await api.verify({ wallet: w.address, nonce: n.nonce, signature: bs58.encode(sig) });
      setSessionToken(session.token);
      await setJson(STORE, { token: session.token, expires_at: session.expires_at, wallet: w.address, kind, user_id: session.user.id } satisfies StoredSession);
      setWallet(w);
      setUserId(session.user.id);
      setRevealed(false);
      setStatus("signedIn");
      loadSettings();
    },
    [loadSettings],
  );

  const signOut = useCallback(async () => {
    const w = wallet;
    await api.logout().catch(() => {});
    await clearLocal();
    await w?.disconnect().catch(() => {});
  }, [wallet, clearLocal]);

  const updateSettings = useCallback(async (u: SettingsUpdate) => {
    const mine = ++settingsSeq.current;
    // show the change at once; the answer (or a refetch on failure) settles it
    setSettings((s) => (s ? mergeSettings(s, u) : s));
    try {
      const next = await api.updateSettings(u);
      if (mine === settingsSeq.current) setSettings(next);
    } catch (e) {
      api.settings().then(setSettings).catch(() => {});
      throw e;
    }
  }, []);

  const hide: HidePnl = settings?.hide_pnl ?? "show";

  const value = useMemo<Ctx>(
    () => ({
      status,
      wallet,
      userId,
      kind: wallet?.kind ?? null,
      signIn,
      signOut,
      settings,
      updateSettings,
      hide,
      revealed,
      setRevealed,
      browsing,
      setBrowsing,
    }),
    [status, wallet, userId, signIn, signOut, settings, updateSettings, hide, revealed, browsing],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function mergeSettings(s: Settings, u: SettingsUpdate): Settings {
  const triggers = { ...s.triggers } as Record<string, object>;
  for (const [k, v] of Object.entries(u.triggers ?? {})) triggers[k] = { ...(triggers[k] ?? {}), ...v };
  return { ...s, ...u, triggers: triggers as Settings["triggers"], quiet_hours: u.quiet_hours !== undefined ? u.quiet_hours : s.quiet_hours } as Settings;
}

/**
 * What to hide right now. `pnl`: per-position results. `balances`: account
 * balance, equity and every money figure about the account.
 */
export function useHidden(): { pnl: boolean; balances: boolean } {
  const { hide, revealed } = useSession();
  if (revealed) return { pnl: false, balances: false };
  return { pnl: hide !== "show", balances: hide === "all" };
}
