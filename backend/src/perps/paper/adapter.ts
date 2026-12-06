/**
 * Paper adapter: simulated isolated-margin perps stored in the database and priced from the
 * market module (CoinGecko). Positions, collateral, margin, fees, funding accrual and
 * liquidation all happen here. Nothing touches a chain.
 *
 * buildOrderTx / buildCloseTx return a clearly marked simulated transaction (network "paper",
 * simulated: true). POST /tx/confirm then executes it at the current price via confirm().
 */
import type { Db } from '../../db/index.js';
import { iso, n, nn } from '../../db/index.js';
import { findAsset, ASSETS } from '../../market/assets.js';
import type { MarketFeed } from '../feed.js';
import {
  OrderRejectedError,
  type Account,
  type Market,
  type OrderRequest,
  type PerpAdapter,
  type Position,
  type PositionEvent,
  type Quote,
  type Side,
  type Unsubscribe,
  type UnsignedTx,
} from '../types.js';
import {
  dirOf,
  equity,
  isLiquidatable,
  liqDistancePct,
  liquidationPrice,
  maintenanceMargin,
  marginHealth,
  pricePnl,
} from './math.js';

export const PAPER_CONFIG = {
  /** Play balance every new paper account starts with, USD. */
  startingBalanceUsd: 10_000,
  /** Taker fee on notional, both open and close (5 bps). */
  takerFee: 0.0005,
  /** Fills are this fraction worse than the mark price (2 bps). */
  halfSpread: 0.0002,
  maxLeverage: 20,
  /** Maintenance margin as a fraction of notional: half the initial margin at max leverage. */
  maintenanceMarginRate: 0.025,
  minCollateralUsd: 1,
  /** How long a built (unconfirmed) paper transaction stays valid. */
  pendingTtlMs: 2 * 60_000,
} as const;
export type PaperConfig = typeof PAPER_CONFIG;

export const PAPER_TX_PREFIX = 'sine-paper-sim:';

export type PendingKind = 'open' | 'add' | 'close' | 'reduce';

export interface PaperPosition extends Position {
  status: 'open' | 'closed' | 'liquidated';
  closedAt: string | null;
  closePrice: number | null;
  closeReason: 'user' | 'liquidation' | null;
  realizedPnlUsd: number | null;
  userId: string;
}

export interface ConfirmResult {
  reference: string;
  kind: PendingKind;
  simulated: true;
  position_id: string;
  market: string;
  side: Side;
  fill_price: number;
  size: number;
  fee_usd: number;
  /** Price P&L realized by a close or reduce. */
  realized_pnl_usd: number | null;
  /** Funding settled by a close or reduce (negative = received). */
  funding_settled_usd: number | null;
  /** Cash returned to the paper balance by a close or reduce. */
  returned_usd: number | null;
  decision_id: string;
  confirmed_at: string;
}

export interface DecisionInput {
  followedPlan: boolean | null;
  context?: Record<string, unknown>;
}

interface PositionRow {
  id: string;
  user_id: string;
  market: string;
  side: Side;
  size: unknown;
  entry_price: unknown;
  leverage: unknown;
  liq_price: unknown;
  collateral: unknown;
  opened_at: unknown;
  closed_at: unknown;
  close_price: unknown;
  status: 'open' | 'closed' | 'liquidated';
  fees_paid: unknown;
  funding_accrued: unknown;
  funding_accrued_at: unknown;
  realized_pnl: unknown;
  close_reason: 'user' | 'liquidation' | null;
}

export type PaperEvent = PositionEvent & { userId: string; wallet: string };

export class PaperAdapter implements PerpAdapter {
  readonly id = 'paper';
  private readonly listeners = new Set<(e: PaperEvent) => void>();
  readonly config: PaperConfig;
  private readonly now: () => Date;

  constructor(
    private readonly db: Db,
    private readonly feed: MarketFeed,
    opts: { now?: () => Date; config?: Partial<PaperConfig> } = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.config = { ...PAPER_CONFIG, ...opts.config };
  }

  // ---------------------------------------------------------------- events

  /** Listen to every paper position event (the trigger engine uses this for liquidations). */
  onEvent(cb: (e: PaperEvent) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  subscribe(wallet: string, cb: (e: PositionEvent) => void): Unsubscribe {
    return this.onEvent((e) => {
      if (e.wallet === wallet) cb(e);
    });
  }

  private emit(e: PaperEvent) {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        // a listener must never break a trade
      }
    }
  }

  // ---------------------------------------------------------------- accounts

  private async user(wallet: string): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(`select id from users where wallet_address = $1`, [wallet]);
    if (!rows[0]) throw new OrderRejectedError('unknown_wallet', 'This wallet has not signed in to sine');
    return rows[0].id;
  }

  private async walletOf(userId: string): Promise<string> {
    const { rows } = await this.db.query<{ wallet_address: string }>(`select wallet_address from users where id = $1`, [userId]);
    return rows[0]?.wallet_address ?? '';
  }

  /** Create the paper account with the starting play balance if it does not exist. */
  async ensureAccount(db: Db, userId: string): Promise<void> {
    await db.query(
      `insert into paper_accounts (user_id, balance_usd, starting_balance_usd, created_at, updated_at)
       values ($1, $2, $2, $3, $3) on conflict (user_id) do nothing`,
      [userId, this.config.startingBalanceUsd, this.now().toISOString()],
    );
  }

  // ---------------------------------------------------------------- reads

  async listMarkets(): Promise<Market[]> {
    const out: Market[] = [];
    for (const a of ASSETS) {
      const p = await this.feed.point(a.symbol);
      out.push({
        symbol: a.symbol,
        maxLeverage: this.config.maxLeverage,
        takerFee: this.config.takerFee,
        makerFee: this.config.takerFee,
        fundingRatePct: p.fundingRatePctPerHour,
        fundingIntervalHours: 1,
        markPrice: p.price,
        source: 'paper (CoinGecko prices)',
      });
    }
    return out;
  }

  /** Metrics for one stored position at a mark price. */
  toPosition(r: PositionRow, wallet: string, mark: number | null): PaperPosition {
    const side = r.side;
    const size = n(r.size);
    const entry = n(r.entry_price);
    const collateral = n(r.collateral);
    const funding = n(r.funding_accrued);
    const open = r.status === 'open';
    const price = open ? mark : nn(r.close_price);
    const liq = open ? liquidationPrice(side, entry, size, collateral - funding, this.config.maintenanceMarginRate) : nn(r.liq_price);
    const eq = price !== null ? equity(side, entry, size, collateral, funding, price) : null;
    const mm = price !== null ? maintenanceMargin(size, price, this.config.maintenanceMarginRate) : null;
    return {
      id: r.id,
      userId: r.user_id,
      wallet,
      market: r.market,
      side,
      size,
      entryPrice: entry,
      markPrice: price,
      leverage: n(r.leverage),
      collateralUsd: collateral,
      unrealizedPnlUsd: open && price !== null ? pricePnl(side, entry, size, price) : null,
      liqPrice: liq,
      marginHealth: open && eq !== null && mm !== null ? marginHealth(eq, mm) : null,
      openedAt: iso(r.opened_at),
      liqDistancePct: open && price !== null && liq !== null ? liqDistancePct(side, price, liq) : null,
      notionalUsd: price !== null ? size * price : null,
      maintenanceMarginUsd: open ? mm : null,
      fundingPaidUsd: funding,
      feesPaidUsd: n(r.fees_paid),
      riskTier: null,
      status: r.status,
      closedAt: iso(r.closed_at),
      closePrice: nn(r.close_price),
      closeReason: r.close_reason,
      realizedPnlUsd: nn(r.realized_pnl),
    };
  }

  private async marks(markets: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const m of new Set(markets)) out.set(m, await this.feed.price(m));
    return out;
  }

  /** Positions for a user (scoped by RLS). Accrues funding and runs liquidation first. */
  async listPositions(userId: string, status: 'open' | 'closed' | 'all' = 'open'): Promise<PaperPosition[]> {
    await this.syncUser(userId);
    const db = this.db.asUser(userId);
    const where = status === 'all' ? '' : status === 'open' ? `and status = 'open'` : `and status <> 'open'`;
    const { rows } = await db.query<PositionRow>(
      `select * from positions where user_id = $1 and adapter = 'paper' ${where} order by opened_at desc`,
      [userId],
    );
    const marks = await this.marks(rows.filter((r) => r.status === 'open').map((r) => r.market));
    const wallet = await this.walletOf(userId);
    return rows.map((r) => this.toPosition(r, wallet, marks.get(r.market) ?? null));
  }

  async getPosition(userId: string, positionId: string): Promise<PaperPosition | null> {
    await this.syncUser(userId);
    const db = this.db.asUser(userId);
    const { rows } = await db.query<PositionRow>(`select * from positions where id = $1 and user_id = $2 and adapter = 'paper'`, [
      positionId,
      userId,
    ]);
    const r = rows[0];
    if (!r) return null;
    const mark = r.status === 'open' ? await this.feed.price(r.market) : null;
    return this.toPosition(r, await this.walletOf(userId), mark);
  }

  async getPositions(wallet: string): Promise<Position[]> {
    return this.listPositions(await this.user(wallet), 'open');
  }

  async accountFor(userId: string): Promise<Account & { startingBalanceUsd: number; balanceUsd: number; realizedPnlUsd: number; feesPaidUsd: number; fundingPaidUsd: number }> {
    const positions = await this.listPositions(userId, 'open');
    const db = this.db.asUser(userId);
    await this.ensureAccount(db, userId);
    const { rows } = await db.query<Record<string, unknown>>(`select * from paper_accounts where user_id = $1`, [userId]);
    const a = rows[0]!;
    const balance = n(a.balance_usd);
    let posEquity = 0;
    let margin = 0;
    let upnl = 0;
    for (const p of positions) {
      posEquity += p.collateralUsd - (p.fundingPaidUsd ?? 0) + (p.unrealizedPnlUsd ?? 0);
      margin += p.collateralUsd;
      upnl += p.unrealizedPnlUsd ?? 0;
    }
    return {
      wallet: await this.walletOf(userId),
      collateralUsd: balance + posEquity,
      marginUsedUsd: margin,
      freeCollateralUsd: balance,
      // isolated margin: each position is liquidated on its own, so the account shows the one closest to it
      health: positions.reduce((h, p) => Math.min(h, p.marginHealth ?? 1), 1),
      unrealizedPnlUsd: upnl,
      riskTier: null,
      startingBalanceUsd: n(a.starting_balance_usd),
      balanceUsd: balance,
      realizedPnlUsd: n(a.realized_pnl_usd),
      feesPaidUsd: n(a.fees_paid_usd),
      fundingPaidUsd: n(a.funding_paid_usd),
    };
  }

  async getAccount(wallet: string): Promise<Account> {
    return this.accountFor(await this.user(wallet));
  }

  /**
   * Start the practice account over: open positions are removed (their plans and conditions go
   * with them, so the trigger engine has nothing left to watch), unconfirmed built transactions
   * are dropped, and the account goes back to the starting balance with zero realized P&L, fees
   * and funding. Closed and liquidated positions, decisions, alerts and recaps are kept as history.
   */
  async reset(userId: string): Promise<{ removedPositions: number }> {
    const now = this.now().toISOString();
    return this.db.asUser(userId).transaction(async (tx) => {
      await tx.query(`delete from pending_txs where user_id = $1 and adapter = 'paper' and confirmed_at is null`, [userId]);
      const del = await tx.query(`delete from positions where user_id = $1 and adapter = 'paper' and status = 'open' returning id`, [userId]);
      await this.ensureAccount(tx, userId);
      await tx.query(
        `update paper_accounts set balance_usd = $2, starting_balance_usd = $2, realized_pnl_usd = 0, fees_paid_usd = 0, funding_paid_usd = 0, updated_at = $3
         where user_id = $1`,
        [userId, this.config.startingBalanceUsd, now],
      );
      return { removedPositions: del.rows.length };
    });
  }

  // ---------------------------------------------------------------- funding and liquidation

  /**
   * Bring open positions up to now: accrue funding since the last accrual at the current rate
   * and mark, then liquidate any position whose mark has crossed its liquidation price.
   * Called before reads, before trades and by the trigger engine's tick.
   */
  async syncUser(userId: string): Promise<PaperEvent[]> {
    const db = this.db.asUser(userId);
    const { rows } = await db.query<PositionRow>(
      `select * from positions where user_id = $1 and adapter = 'paper' and status = 'open'`,
      [userId],
    );
    if (!rows.length) return [];
    const wallet = await this.walletOf(userId);
    const events: PaperEvent[] = [];
    const now = this.now();
    for (const r of rows) {
      const point = await this.feed.point(r.market);
      const mark = point.price;
      const size = n(r.size);
      const lastAt = r.funding_accrued_at ? new Date(iso(r.funding_accrued_at)!) : new Date(iso(r.opened_at)!);
      const hours = Math.max(0, (now.getTime() - lastAt.getTime()) / 3600_000);
      const rate = point.fundingRatePctPerHour ?? 0;
      const payment = size * mark * (rate / 100) * hours * dirOf(r.side);
      const funding = n(r.funding_accrued) + payment;
      const entry = n(r.entry_price);
      const collateral = n(r.collateral);
      const liq = liquidationPrice(r.side, entry, size, collateral - funding, this.config.maintenanceMarginRate);

      if (isLiquidatable(r.side, mark, liq)) {
        // Isolated margin: the whole collateral is lost. Price P&L is booked at the liquidation
        // price; what is left at that price (the maintenance margin) is the liquidation penalty.
        const pnlAtLiq = pricePnl(r.side, entry, size, liq);
        const penalty = Math.max(0, collateral - funding + pnlAtLiq);
        const done = await db.transaction(async (tx) => {
          const upd = await tx.query(
            `update positions set status = 'liquidated', closed_at = $2, close_price = $3, close_reason = 'liquidation',
               liq_price = $3, funding_accrued = $4, funding_accrued_at = $2, realized_pnl = coalesce(realized_pnl, 0) + $5,
               fees_paid = fees_paid + $6, funding_settled = funding_settled + $4, result_quality = 'exact'
             where id = $1 and status = 'open' returning id`,
            [r.id, now.toISOString(), liq, funding, pnlAtLiq, penalty],
          );
          if (!upd.rows.length) return false;
          await tx.query(
            `insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, realized_pnl, fees, funding, liquidation, source, external_key)
             values ($1, $2, $3, 'closed', $4, 0, $5, $6, $7, $8, true, 'sine', 'liquidation') on conflict do nothing`,
            [r.id, userId, now.toISOString(), size, liq, pnlAtLiq, penalty, funding],
          );
          await tx.query(
            `update paper_accounts set realized_pnl_usd = realized_pnl_usd + $2, funding_paid_usd = funding_paid_usd + $3,
               fees_paid_usd = fees_paid_usd + $4, updated_at = $5 where user_id = $1`,
            [userId, pnlAtLiq, funding, penalty, now.toISOString()],
          );
          return true;
        });
        if (done) {
          const e: PaperEvent = { type: 'liquidated', positionId: r.id, price: liq, userId, wallet };
          events.push(e);
          this.emit(e);
        }
        continue;
      }

      if (hours > 0) {
        await db.query(
          `update positions set funding_accrued = $2, funding_accrued_at = $3, liq_price = $4
           where id = $1 and status = 'open' and funding_accrued_at is not distinct from $5`,
          [r.id, funding, now.toISOString(), liq, r.funding_accrued_at === null ? null : iso(r.funding_accrued_at)],
        );
      }
    }
    return events;
  }

  /** Sync every user with an open paper position (the engine's tick). */
  async syncAll(): Promise<PaperEvent[]> {
    const { rows } = await this.db.query<{ user_id: string }>(
      `select distinct user_id from positions where adapter = 'paper' and status = 'open'`,
    );
    const out: PaperEvent[] = [];
    for (const r of rows) out.push(...(await this.syncUser(r.user_id)));
    return out;
  }

  // ---------------------------------------------------------------- quotes and simulated transactions

  private fillPrice(mark: number, side: Side, opening: boolean): number {
    // Buying (open long, close short) fills above mark; selling fills below.
    const buying = (side === 'long') === opening;
    return mark * (1 + (buying ? 1 : -1) * this.config.halfSpread);
  }

  private validate(req: OrderRequest) {
    const asset = findAsset(req.market);
    if (!asset) throw new OrderRejectedError('unknown_market', `Unknown market "${req.market}"`);
    if (!(req.leverage >= 1 && req.leverage <= this.config.maxLeverage)) {
      throw new OrderRejectedError('leverage_out_of_range', `Leverage must be between 1 and ${this.config.maxLeverage}`);
    }
    if (!(req.collateralUsd >= this.config.minCollateralUsd)) {
      throw new OrderRejectedError('collateral_too_small', `Collateral must be at least $${this.config.minCollateralUsd}`);
    }
    return asset.symbol;
  }

  async quoteOrder(req: OrderRequest): Promise<Quote> {
    const market = this.validate(req);
    const mark = await this.feed.price(market);
    return this.quoteAt(market, req, mark);
  }

  private quoteAt(market: string, req: OrderRequest, mark: number): Quote & { maintenanceMarginUsd: number; liqDistancePct: number; marginHealth: number; markPrice: number } {
    const fill = this.fillPrice(mark, req.side, true);
    const notional = req.collateralUsd * req.leverage;
    const size = notional / fill;
    const liq = liquidationPrice(req.side, fill, size, req.collateralUsd, this.config.maintenanceMarginRate);
    const mm = maintenanceMargin(size, fill, this.config.maintenanceMarginRate);
    return {
      market,
      side: req.side,
      estFillPrice: fill,
      sizeBase: size,
      notionalUsd: notional,
      feesUsd: notional * this.config.takerFee,
      liqPrice: liq,
      leverage: req.leverage,
      maintenanceMarginUsd: mm,
      liqDistancePct: liqDistancePct(req.side, fill, liq),
      marginHealth: marginHealth(req.collateralUsd, mm),
      markPrice: mark,
    };
  }

  private simulatedTx(
    reference: string,
    description: string,
    payload: Record<string, unknown> & { kind: PendingKind },
    expiresAt: string,
  ): UnsignedTx & { reference: string; kind: PendingKind } {
    const body = {
      simulated: true,
      warning: 'Simulated sine paper trade. Not a Solana transaction: nothing to sign or send. Confirm with POST /tx/confirm.',
      reference,
      ...payload,
    };
    return {
      transaction: PAPER_TX_PREFIX + Buffer.from(JSON.stringify(body)).toString('base64'),
      simulated: true,
      network: 'paper',
      adapter: this.id,
      description,
      expiresAt,
      reference,
      kind: payload.kind,
    };
  }

  private async openPosition(db: Db, userId: string, market: string): Promise<PositionRow | null> {
    const { rows } = await db.query<PositionRow>(
      `select * from positions where user_id = $1 and market = $2 and adapter = 'paper' and status = 'open' limit 1`,
      [userId, market],
    );
    return rows[0] ?? null;
  }

  async buildOrderTx(req: OrderRequest): Promise<UnsignedTx & { reference: string; kind: PendingKind }> {
    const market = this.validate(req);
    const userId = await this.user(req.wallet);
    await this.syncUser(userId);
    const db = this.db.asUser(userId);
    await this.ensureAccount(db, userId);
    const quote = await this.quoteOrder(req);
    const existing = await this.openPosition(db, userId, market);
    if (existing && existing.side !== req.side) {
      throw new OrderRejectedError(
        'opposite_position_open',
        `You have an open ${existing.side} ${market} position. Close or reduce it first (POST /positions/${existing.id}/close/build).`,
      );
    }
    const { rows } = await db.query<{ balance_usd: unknown }>(`select balance_usd from paper_accounts where user_id = $1`, [userId]);
    const balance = n(rows[0]?.balance_usd);
    if (balance < req.collateralUsd + quote.feesUsd) {
      throw new OrderRejectedError(
        'insufficient_balance',
        `Paper balance $${balance.toFixed(2)} is less than collateral plus fee ($${(req.collateralUsd + quote.feesUsd).toFixed(2)})`,
      );
    }
    const kind: PendingKind = existing ? 'add' : 'open';
    const now = this.now();
    const expires = new Date(now.getTime() + this.config.pendingTtlMs).toISOString();
    const ins = await db.query<{ id: string }>(
      `insert into pending_txs (user_id, adapter, kind, position_id, request, quote, created_at, expires_at)
       values ($1, 'paper', $2, $3, $4, $5, $6, $7) returning id`,
      [userId, kind, existing?.id ?? null, JSON.stringify({ ...req, market }), JSON.stringify(quote), now.toISOString(), expires],
    );
    const ref = ins.rows[0]!.id;
    const verb = kind === 'add' ? 'Add to' : 'Open';
    return this.simulatedTx(
      ref,
      `${verb} ${req.side} ${market}: $${req.collateralUsd.toFixed(2)} collateral at ${req.leverage}x (paper, simulated)`,
      { kind, market, side: req.side, collateral_usd: req.collateralUsd, leverage: req.leverage },
      expires,
    );
  }

  async buildCloseTx(wallet: string, market: string, pct: number): Promise<UnsignedTx & { reference: string; kind: PendingKind }> {
    const userId = await this.user(wallet);
    const asset = findAsset(market);
    if (!asset) throw new OrderRejectedError('unknown_market', `Unknown market "${market}"`);
    if (!(pct > 0 && pct <= 100)) throw new OrderRejectedError('invalid_pct', 'pct must be greater than 0 and at most 100');
    await this.syncUser(userId);
    const db = this.db.asUser(userId);
    const pos = await this.openPosition(db, userId, asset.symbol);
    if (!pos) throw new OrderRejectedError('position_not_open', `No open ${asset.symbol} paper position`);
    const kind: PendingKind = pct >= 100 ? 'close' : 'reduce';
    const now = this.now();
    const expires = new Date(now.getTime() + this.config.pendingTtlMs).toISOString();
    const ins = await db.query<{ id: string }>(
      `insert into pending_txs (user_id, adapter, kind, position_id, request, created_at, expires_at)
       values ($1, 'paper', $2, $3, $4, $5, $6) returning id`,
      [userId, kind, pos.id, JSON.stringify({ wallet, market: asset.symbol, pct }), now.toISOString(), expires],
    );
    const ref = ins.rows[0]!.id;
    return this.simulatedTx(
      ref,
      `${kind === 'close' ? 'Close' : `Reduce by ${pct}%`} ${pos.side} ${asset.symbol} (paper, simulated)`,
      { kind, market: asset.symbol, side: pos.side, pct, position_id: pos.id },
      expires,
    );
  }

  /** Look up a built paper transaction by its reference (for the API). */
  async pending(userId: string, reference: string) {
    const { rows } = await this.db
      .asUser(userId)
      .query<{ id: string; kind: PendingKind; position_id: string | null; request: any; quote: any; expires_at: unknown; confirmed_at: unknown; result: ConfirmResult | null }>(
        `select * from pending_txs where id = $1 and user_id = $2`,
        [reference, userId],
      );
    return rows[0] ?? null;
  }

  /**
   * Execute a built paper transaction at the current price. No chain call. Idempotent:
   * confirming the same reference twice returns the first result.
   */
  async confirm(userId: string, reference: string, decision: DecisionInput): Promise<ConfirmResult> {
    const p = await this.pending(userId, reference);
    if (!p) throw new OrderRejectedError('unknown_reference', 'No built paper transaction with this reference');
    if (p.confirmed_at && p.result) return p.result;
    if (new Date(iso(p.expires_at)!).getTime() < this.now().getTime()) {
      throw new OrderRejectedError('expired', 'This paper transaction expired. Build it again.');
    }
    await this.syncUser(userId);
    const req = p.request as { market: string; side?: Side; collateralUsd?: number; leverage?: number; slippage?: number; pct?: number };
    const mark = await this.feed.price(req.market);
    const now = this.now().toISOString();
    const db = this.db.asUser(userId);
    const fee = this.config.takerFee;
    const mmr = this.config.maintenanceMarginRate;

    const result = await db.transaction(async (tx): Promise<ConfirmResult | null> => {
      const claim = await tx.query(`update pending_txs set confirmed_at = $2 where id = $1 and confirmed_at is null returning id`, [
        reference,
        now,
      ]);
      if (!claim.rows.length) return null;

      let out: Omit<ConfirmResult, 'decision_id'>;
      // For the position's story: size before and after this fill, and funding it settled.
      let sizeBefore = 0;
      let sizeAfter = 0;
      let fundingSettled: number | null = null;
      if (p.kind === 'open' || p.kind === 'add') {
        const side = req.side!;
        const collateral = req.collateralUsd!;
        const lev = req.leverage!;
        const fill = this.fillPrice(mark, side, true);
        if (req.slippage !== undefined && p.quote) {
          const drift = Math.abs(fill - Number(p.quote.estFillPrice)) / Number(p.quote.estFillPrice);
          if (drift > req.slippage) throw new OrderRejectedError('slippage_exceeded', `Price moved ${(drift * 100).toFixed(2)}% since the quote`);
        }
        const notional = collateral * lev;
        const size = notional / fill;
        const feeUsd = notional * fee;
        const acct = await tx.query<{ balance_usd: unknown }>(`select balance_usd from paper_accounts where user_id = $1 for update`, [userId]);
        if (n(acct.rows[0]?.balance_usd) < collateral + feeUsd) {
          throw new OrderRejectedError('insufficient_balance', 'Paper balance is too low for this order');
        }
        let positionId: string;
        if (p.kind === 'open') {
          const existing = await this.openPosition(tx, userId, req.market);
          if (existing) throw new OrderRejectedError('position_already_open', `A ${req.market} position opened since this was built. Build again.`);
          const liq = liquidationPrice(side, fill, size, collateral, mmr);
          sizeAfter = size;
          const ins = await tx.query<{ id: string }>(
            `insert into positions (user_id, market, side, size, entry_price, leverage, liq_price, collateral, opened_at,
               adapter, status, fees_paid, funding_accrued, funding_accrued_at, max_leverage)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'paper', 'open', $10, 0, $9, $6) returning id`,
            [userId, req.market, side, size, fill, lev, liq, collateral, now, feeUsd],
          );
          positionId = ins.rows[0]!.id;
        } else {
          const pos = await tx.query<PositionRow>(`select * from positions where id = $1 and status = 'open' for update`, [p.position_id]);
          const r = pos.rows[0];
          if (!r) throw new OrderRejectedError('position_not_open', 'The position closed since this was built');
          const s0 = n(r.size);
          const e0 = n(r.entry_price);
          const newSize = s0 + size;
          sizeBefore = s0;
          sizeAfter = newSize;
          const newEntry = (s0 * e0 + size * fill) / newSize;
          const newColl = n(r.collateral) + collateral;
          const liq = liquidationPrice(side, newEntry, newSize, newColl - n(r.funding_accrued), mmr);
          await tx.query(
            `update positions set size = $2, entry_price = $3, collateral = $4, leverage = $5, liq_price = $6, fees_paid = fees_paid + $7,
               max_leverage = greatest(coalesce(max_leverage, 0), $5) where id = $1`,
            [r.id, newSize, newEntry, newColl, (newSize * newEntry) / newColl, liq, feeUsd],
          );
          positionId = r.id;
        }
        await tx.query(
          `update paper_accounts set balance_usd = balance_usd - $2, fees_paid_usd = fees_paid_usd + $3, updated_at = $4 where user_id = $1`,
          [userId, collateral + feeUsd, feeUsd, now],
        );
        out = {
          reference,
          kind: p.kind,
          simulated: true,
          position_id: positionId,
          market: req.market,
          side,
          fill_price: fill,
          size,
          fee_usd: feeUsd,
          realized_pnl_usd: null,
          funding_settled_usd: null,
          returned_usd: null,
          confirmed_at: now,
        };
      } else {
        const pos = await tx.query<PositionRow>(`select * from positions where id = $1 and status = 'open' for update`, [p.position_id]);
        const r = pos.rows[0];
        if (!r) throw new OrderRejectedError('position_not_open', 'This position is no longer open');
        const pct = Math.min(100, req.pct ?? 100);
        const frac = pct / 100;
        const size = n(r.size);
        const closeSize = size * frac;
        const fill = this.fillPrice(mark, r.side, false);
        const pnl = pricePnl(r.side, n(r.entry_price), closeSize, fill);
        const feeUsd = closeSize * fill * fee;
        const collPart = n(r.collateral) * frac;
        const fundPart = n(r.funding_accrued) * frac;
        const returned = Math.max(0, collPart - fundPart + pnl - feeUsd);
        sizeBefore = size;
        sizeAfter = p.kind === 'close' ? 0 : size - closeSize;
        fundingSettled = fundPart;
        if (p.kind === 'close') {
          await tx.query(
            `update positions set status = 'closed', closed_at = $2, close_price = $3, close_reason = 'user',
               realized_pnl = coalesce(realized_pnl, 0) + $4, fees_paid = fees_paid + $5, funding_settled = funding_settled + $6,
               result_quality = 'exact', closed_via = 'sine' where id = $1`,
            [r.id, now, fill, pnl, feeUsd, fundPart],
          );
        } else {
          const remaining = size - closeSize;
          const coll = n(r.collateral) - collPart;
          const fund = n(r.funding_accrued) - fundPart;
          const liq = liquidationPrice(r.side, n(r.entry_price), remaining, coll - fund, mmr);
          await tx.query(
            `update positions set size = $2, collateral = $3, funding_accrued = $4, liq_price = $5,
               realized_pnl = coalesce(realized_pnl, 0) + $6, fees_paid = fees_paid + $7, funding_settled = funding_settled + $8 where id = $1`,
            [r.id, remaining, coll, fund, liq, pnl, feeUsd, fundPart],
          );
        }
        await tx.query(
          `update paper_accounts set balance_usd = balance_usd + $2, realized_pnl_usd = realized_pnl_usd + $3,
             fees_paid_usd = fees_paid_usd + $4, funding_paid_usd = funding_paid_usd + $5, updated_at = $6 where user_id = $1`,
          [userId, returned, pnl, feeUsd, fundPart, now],
        );
        out = {
          reference,
          kind: p.kind,
          simulated: true,
          position_id: r.id,
          market: r.market,
          side: r.side,
          fill_price: fill,
          size: closeSize,
          fee_usd: feeUsd,
          realized_pnl_usd: pnl,
          funding_settled_usd: fundPart,
          returned_usd: returned,
          confirmed_at: now,
        };
      }

      const dec = await tx.query<{ id: string }>(
        `insert into decisions (user_id, position_id, action, followed_plan, context, created_at)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          userId,
          out.position_id,
          p.kind,
          decision.followedPlan,
          JSON.stringify({
            adapter: 'paper',
            simulated: true,
            reference,
            mark_price: mark,
            fill_price: out.fill_price,
            size: out.size,
            fee_usd: out.fee_usd,
            realized_pnl_usd: out.realized_pnl_usd,
            request: p.request,
            ...decision.context,
          }),
          now,
        ],
      );
      const full: ConfirmResult = { ...out, decision_id: dec.rows[0]!.id };
      const eventKind = p.kind === 'open' ? 'opened' : p.kind === 'add' ? 'added' : p.kind === 'reduce' ? 'reduced' : 'closed';
      await tx.query(
        `insert into position_events (position_id, user_id, at, kind, size_before, size_after, price, realized_pnl, fees, funding, source, external_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'sine', $11) on conflict do nothing`,
        [out.position_id, userId, now, eventKind, sizeBefore, sizeAfter, out.fill_price, out.realized_pnl_usd, out.fee_usd, fundingSettled, `decision:${full.decision_id}`],
      );
      await tx.query(`update pending_txs set result = $2, position_id = $3 where id = $1`, [reference, JSON.stringify(full), out.position_id]);
      return full;
    });

    if (!result) {
      const again = await this.pending(userId, reference);
      if (again?.result) return again.result;
      throw new OrderRejectedError('already_confirmed', 'This paper transaction was already confirmed');
    }
    const wallet = await this.walletOf(userId);
    if (result.kind === 'close') {
      this.emit({ type: 'closed', positionId: result.position_id, closePrice: result.fill_price, userId, wallet });
    } else {
      const pos = await this.getPosition(userId, result.position_id);
      if (pos) this.emit({ type: result.kind === 'open' ? 'opened' : 'updated', position: pos, userId, wallet });
    }
    return result;
  }
}
