/**
 * SAMPLE DATA. The only mock in the app.
 *
 * Positions and history in the shape of the brief's data model (`positions` table:
 * user_id, market, side, size, entry_price, leverage, liq_price, opened_at, closed_at,
 * adapter), plus the three fields a closed row needs to be shown (exit_price,
 * realized_pnl_usd, close_reason). Standard trading terms, as the API will use.
 *
 * To swap for the API: replace `loadPositions` with `api.positions()` (GET /positions)
 * once it exists. Nothing else in the app imports from src/mock.
 */

export type PositionSide = "long" | "short";

export type PositionRow = {
  id: string;
  user_id: string;
  market: string;
  side: PositionSide;
  /** in the asset */
  size: number;
  entry_price: number;
  leverage: number;
  liq_price: number;
  opened_at: string;
  closed_at: string | null;
  adapter: "paper" | "phoenix";
  /** closed rows only */
  exit_price?: number;
  realized_pnl_usd?: number;
  close_reason?: "closed" | "liquidated";
};

/** margin implied by size, entry and leverage */
export const marginOf = (p: PositionRow) => (p.size * p.entry_price) / p.leverage;

/** Unrealized result at a mark price. */
export const unrealizedPnl = (p: PositionRow, mark: number) =>
  (p.side === "long" ? 1 : -1) * p.size * (mark - p.entry_price);

const HOUR = 3_600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

/**
 * Sample rows. Entries are placed a little off the current price so the
 * result reads sensibly whatever the live price is; a real API returns fixed numbers.
 */
function build(prices: Record<string, number>): { open: PositionRow[]; closed: PositionRow[] } {
  const sol = prices.SOL ?? 68.75;
  const eth = prices.ETH ?? 1608.43;
  const btc = prices.BTC ?? 52577;
  const liq = (side: PositionSide, entry: number, lev: number) =>
    side === "long" ? entry * (1 - 1 / lev + 0.005) : entry * (1 + 1 / lev - 0.005);
  const open: PositionRow[] = [
    {
      id: "sample-1",
      user_id: "sample-user",
      market: "SOL",
      side: "long",
      size: 14.5,
      entry_price: sol * 0.9985,
      leverage: 5,
      liq_price: liq("long", sol * 0.9985, 5),
      opened_at: iso(9 * 60_000),
      closed_at: null,
      adapter: "paper",
    },
    {
      id: "sample-2",
      user_id: "sample-user",
      market: "ETH",
      side: "short",
      size: 0.62,
      entry_price: eth * 0.994,
      leverage: 8,
      liq_price: liq("short", eth * 0.994, 8),
      opened_at: iso(30 * HOUR),
      closed_at: null,
      adapter: "paper",
    },
  ];
  const closedEntry = btc * 1.031;
  const closed: PositionRow[] = [
    {
      id: "sample-3",
      user_id: "sample-user",
      market: "BTC",
      side: "short",
      size: 0.019,
      entry_price: closedEntry,
      leverage: 10,
      liq_price: liq("short", closedEntry, 10),
      opened_at: iso(80 * HOUR),
      closed_at: iso(52 * HOUR),
      adapter: "paper",
      exit_price: btc * 1.012,
      realized_pnl_usd: 0.019 * (closedEntry - btc * 1.012),
      close_reason: "closed",
    },
  ];
  return { open, closed };
}

/** Swap point for GET /positions. `prices` only anchors the sample entries. */
export function loadPositions(prices: Record<string, number>) {
  return build(prices);
}

/** Sample balance for the ticket's "Available" line until the wallet is connected. */
export const SAMPLE_BALANCE = 10_000;
