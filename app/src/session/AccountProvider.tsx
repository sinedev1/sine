/**
 * The signed-in account, polled once for the whole app: GET /portfolio
 * (balance, equity, open positions) and GET /positions?status=closed.
 * Screens call refresh() after an order or a close.
 */
import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { useClosedPositions, usePortfolio, type Remote } from "../api/hooks";
import type { Portfolio, Position } from "../api/types";
import { useSession } from "./SessionProvider";

type Ctx = {
  portfolio: Remote<Portfolio>;
  closed: Remote<{ adapter: string; positions: Position[] }>;
  /** open positions, newest first */
  open: Position[];
  /** closed and liquidated positions, newest first */
  history: Position[];
  /** true when the account trades play money (paper adapter) */
  simulated: boolean | null;
  adapter: string | null;
  refresh: () => Promise<void>;
};

const AccountContext = createContext<Ctx | null>(null);

export function useAccount(): Ctx {
  const c = useContext(AccountContext);
  if (!c) throw new Error("useAccount outside AccountProvider");
  return c;
}

const newest = (a: Position, b: Position) => (b.closed_at ?? b.opened_at ?? "").localeCompare(a.closed_at ?? a.opened_at ?? "");

export function AccountProvider({ children }: { children: ReactNode }) {
  const { userId, status, revealed, hide } = useSession();
  const key = status === "signedIn" ? userId : null;
  // one-tap reveal: ask the server for the hidden figures (hide_pnl stays as set)
  const reveal = revealed && hide !== "show";
  const portfolio = usePortfolio(key, reveal);
  const closed = useClosedPositions(key, reveal);
  const refreshP = portfolio.refresh;
  const refreshC = closed.refresh;
  const refresh = useCallback(() => Promise.all([refreshP(), refreshC()]).then(() => {}), [refreshP, refreshC]);
  const value = useMemo<Ctx>(() => {
    const open = (portfolio.data?.positions ?? []).filter((p) => p.status === "open").sort(newest);
    const history = (closed.data?.positions ?? []).filter((p) => p.status !== "open").sort(newest);
    return {
      portfolio,
      closed,
      open,
      history,
      simulated: portfolio.data?.simulated ?? null,
      adapter: portfolio.data?.adapter ?? null,
      refresh,
    };
  }, [portfolio, closed, refresh]);
  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}
