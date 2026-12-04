/**
 * perps: the protocol adapter interface from the build brief. Everything else in sine talks
 * to perp venues only through PerpAdapter. Milestone 1 defines the types; the paper adapter
 * and the live Solana adapter arrive in milestone 2.
 *
 * Hard rules: the backend never holds keys or signs. Adapters build unsigned transactions
 * for the user's wallet to sign. No adapter ever places, closes or changes a position on
 * its own.
 */

export type Side = 'long' | 'short';

export interface Market {
  /** e.g. "SOL" */
  symbol: string;
  maxLeverage: number;
  /** Fees as fractions of notional (0.0005 = 5 bps). */
  takerFee: number;
  makerFee: number;
  /** Current funding rate, percent per funding interval. */
  fundingRatePct: number | null;
  fundingIntervalHours: number | null;
  markPrice: number | null;
}

export interface Position {
  id: string;
  wallet: string;
  market: string;
  side: Side;
  /** Size in base units. */
  size: number;
  entryPrice: number;
  markPrice: number | null;
  leverage: number;
  collateralUsd: number;
  unrealizedPnlUsd: number | null;
  /** Every adapter must report liquidation price and margin health; the liq_distance trigger depends on them. */
  liqPrice: number | null;
  /** 0 = liquidatable, 1 = no margin used. */
  marginHealth: number | null;
  openedAt: string;
}

export interface Account {
  wallet: string;
  collateralUsd: number;
  marginUsedUsd: number;
  freeCollateralUsd: number;
  /** 0 = liquidatable, 1 = no margin used. */
  health: number;
}

export interface OrderRequest {
  wallet: string;
  market: string;
  side: Side;
  /** Collateral the user puts in, USD. */
  collateralUsd: number;
  leverage: number;
  /** Max acceptable slippage as a fraction. */
  slippage?: number;
}

export interface Quote {
  market: string;
  side: Side;
  estFillPrice: number;
  sizeBase: number;
  notionalUsd: number;
  feesUsd: number;
  liqPrice: number;
  leverage: number;
}

export interface UnsignedTx {
  /** Base64-encoded unsigned transaction for the wallet to sign. Paper adapter uses a sentinel. */
  transaction: string;
  network: 'devnet' | 'paper';
  adapter: string;
  /** What the transaction does, for display before signing. */
  description: string;
  expiresAt: string | null;
}

export type PositionEvent =
  | { type: 'opened'; position: Position }
  | { type: 'updated'; position: Position }
  | { type: 'closed'; positionId: string; closePrice: number }
  | { type: 'liquidated'; positionId: string; price: number };

export type Unsubscribe = () => void;

export interface PerpAdapter {
  /** Adapter id stored in positions.adapter, e.g. "paper". */
  readonly id: string;
  listMarkets(): Promise<Market[]>; // symbol, max leverage, fees, funding
  getPositions(wallet: string): Promise<Position[]>;
  getAccount(wallet: string): Promise<Account>; // collateral, margin, health
  quoteOrder(req: OrderRequest): Promise<Quote>; // est. fill, fees, liq price
  buildOrderTx(req: OrderRequest): Promise<UnsignedTx>;
  buildCloseTx(wallet: string, market: string, pct: number): Promise<UnsignedTx>;
  subscribe(wallet: string, cb: (e: PositionEvent) => void): Unsubscribe;
}
