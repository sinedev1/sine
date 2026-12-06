/**
 * perps: the protocol adapter interface from the build brief. Everything else in sine talks
 * to perp venues only through PerpAdapter. Implementations: the paper adapter (execution,
 * default) and the Phoenix adapter (reads, and unsigned mainnet transactions for the wallet).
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
  /** Open interest in USD, when the venue reports it. */
  openInterestUsd?: number | null;
  /** Where these numbers come from, e.g. "paper (CoinGecko prices)" or "phoenix". */
  source?: string;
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
  /** null when the venue does not report it. */
  openedAt: string | null;
  /** Percent the price must move against the position to reach liqPrice. */
  liqDistancePct?: number | null;
  notionalUsd?: number | null;
  maintenanceMarginUsd?: number | null;
  /** Funding paid so far (negative = received), USD. */
  fundingPaidUsd?: number | null;
  feesPaidUsd?: number | null;
  /** Venue-specific risk label, e.g. Phoenix riskTier. */
  riskTier?: string | null;
}

export interface Account {
  wallet: string;
  /** Total account equity: free cash plus position collateral and unrealized P&L, USD. */
  collateralUsd: number;
  marginUsedUsd: number;
  freeCollateralUsd: number;
  /** 1 − maintenance margin / backing collateral for the margin account (or isolated position) closest to liquidation. 0 = liquidatable, 1 = no margin used. */
  health: number;
  unrealizedPnlUsd?: number | null;
  /** Venue-specific risk label, e.g. Phoenix riskTier. */
  riskTier?: string | null;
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
  /**
   * Base64-encoded unsigned transaction for the wallet to sign. The paper adapter returns a
   * clearly marked simulated payload ("sine-paper-sim:" + base64 JSON) that is never sent anywhere.
   */
  transaction: string;
  /** true for paper: nothing to sign or send; confirm it with POST /tx/confirm. */
  simulated: boolean;
  network: 'paper' | 'solana-devnet' | 'solana-mainnet';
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

/** Thrown by adapters for operations that exist in the interface but are switched off. */
export class AdapterNotEnabledError extends Error {
  constructor(
    public readonly adapter: string,
    public readonly operation: string,
    message?: string,
  ) {
    super(message ?? `${operation} is not enabled on the ${adapter} adapter`);
    this.name = 'AdapterNotEnabledError';
  }
}

/** A request the adapter cannot fill (bad leverage, not enough balance, unknown market...). */
export class OrderRejectedError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OrderRejectedError';
  }
}
