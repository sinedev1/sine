/**
 * Bookkeeping for Phoenix transactions sine built: the pending_txs row at build time, and at
 * confirm time reading the transaction the wallet reports from chain (read-only) to record the
 * outcome and the decisions row. sine never signs or sends; the client sends and reports the
 * signature.
 */
import type { Db } from '../../db/index.js';
import { base58Decode } from '../../auth/base58.js';
import { OrderRejectedError } from '../types.js';
import type { PhoenixUnsignedTx } from './adapter.js';
import type { ChainTx, SolanaReader } from './chain.js';
import { PHOENIX_PROGRAM } from './tx.js';

/** Built Phoenix transactions stay confirmable this long (the chain decides whether they landed). */
const PENDING_TTL_MS = 30 * 60_000;

export type PhoenixKind = 'open' | 'add' | 'close' | 'reduce';

export interface PhoenixConfirmResult {
  status: 'confirmed' | 'pending' | 'failed';
  reference: string;
  kind: PhoenixKind;
  signature: string;
  slot: number | null;
  block_time: string | null;
  chain_error: unknown;
  market: string;
  side: string;
  size: number | null;
  notional_usd: number | null;
  est_fee_usd: number | null;
  decision_id: string | null;
  confirmed_at: string | null;
  explorer_url: string;
}

export const explorerUrl = (sig: string) => `https://solscan.io/tx/${sig}`;

export function isSignature(s: string): boolean {
  try {
    return base58Decode(s).length === 64;
  } catch {
    return false;
  }
}

export class PhoenixTrading {
  constructor(
    private readonly db: Db,
    private readonly reader: SolanaReader | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(userId: string, wallet: string, tx: PhoenixUnsignedTx): Promise<{ reference: string; kind: PhoenixKind }> {
    const kind = tx.details.kind as PhoenixKind;
    const now = this.now();
    const { rows } = await this.db.asUser(userId).query<{ id: string }>(
      `insert into pending_txs (user_id, adapter, kind, position_id, request, quote, created_at, expires_at)
       values ($1, 'phoenix', $2, null, $3, null, $4, $5) returning id`,
      [
        userId,
        kind,
        JSON.stringify({ wallet, ...tx.details, phoenix_ix_data: tx.phoenixIxData, last_valid_block_height: tx.lastValidBlockHeight }),
        now.toISOString(),
        new Date(now.getTime() + PENDING_TTL_MS).toISOString(),
      ],
    );
    return { reference: rows[0]!.id, kind };
  }

  /** Read the reported signature from chain and record the outcome. Idempotent once final. */
  async confirm(
    userId: string,
    wallet: string,
    pending: { id: string; kind: PhoenixKind; request: any; result: PhoenixConfirmResult | null },
    signature: string | undefined,
    decisionContext: Record<string, unknown> = {},
  ): Promise<PhoenixConfirmResult> {
    if (pending.result && pending.result.status !== 'pending') return pending.result;
    if (!this.reader) throw new OrderRejectedError('chain_unavailable', 'No Solana RPC configured; cannot read the transaction');
    if (!signature) throw new OrderRejectedError('signature_required', 'Phoenix transactions need the signature the wallet returned after sending');
    if (!isSignature(signature)) throw new OrderRejectedError('invalid_signature', 'signature must be a base58 transaction signature');

    const req = pending.request as Record<string, any>;
    const base: PhoenixConfirmResult = {
      status: 'pending',
      reference: pending.id,
      kind: pending.kind,
      signature,
      slot: null,
      block_time: null,
      chain_error: null,
      market: req.market,
      side: req.side,
      size: req.size ?? null,
      notional_usd: req.notional_usd ?? null,
      est_fee_usd: null,
      decision_id: null,
      confirmed_at: null,
      explorer_url: explorerUrl(signature),
    };

    const chainTx = await this.reader.getTransaction(signature);
    if (!chainTx) {
      const st = await this.reader.signatureState(signature);
      if (st.err) return { ...base, status: 'failed', chain_error: st.err };
      return base; // not landed yet (or not confirmed): the client can call again
    }
    this.assertMatches(chainTx, wallet, req.phoenix_ix_data ?? []);

    const nowIso = this.now().toISOString();
    if (chainTx.err !== null) {
      const failed: PhoenixConfirmResult = { ...base, status: 'failed', slot: chainTx.slot, block_time: chainTx.block_time, chain_error: chainTx.err, confirmed_at: nowIso };
      await this.db.asUser(userId).query(`update pending_txs set result = $2 where id = $1`, [pending.id, JSON.stringify(failed)]);
      return failed;
    }

    const db = this.db.asUser(userId);
    const done = await db.transaction(async (tx) => {
      const claim = await tx.query(`update pending_txs set confirmed_at = $2 where id = $1 and confirmed_at is null returning id`, [pending.id, nowIso]);
      if (!claim.rows.length) return null;
      const d = await tx.query<{ id: string }>(
        `insert into decisions (user_id, position_id, action, followed_plan, context, created_at) values ($1, null, $2, null, $3, $4) returning id`,
        [
          userId,
          pending.kind,
          JSON.stringify({
            adapter: 'phoenix',
            network: 'solana-mainnet',
            signature,
            slot: chainTx.slot,
            market: req.market,
            side: req.side,
            size: req.size,
            notional_usd: req.notional_usd,
            phoenix_position_id: req.position_id ?? null,
            ...decisionContext,
          }),
          nowIso,
        ],
      );
      const result: PhoenixConfirmResult = {
        ...base,
        status: 'confirmed',
        slot: chainTx.slot,
        block_time: chainTx.block_time,
        decision_id: d.rows[0]!.id,
        confirmed_at: nowIso,
      };
      await tx.query(`update pending_txs set result = $2 where id = $1`, [pending.id, JSON.stringify(result)]);
      return result;
    });
    if (done) return done;
    const { rows } = await db.query<{ result: PhoenixConfirmResult }>(`select result from pending_txs where id = $1`, [pending.id]);
    return rows[0]!.result;
  }

  /** The reported transaction must be this wallet's and carry the Phoenix instruction sine built. */
  private assertMatches(chainTx: ChainTx, wallet: string, ixData: string[]) {
    if (chainTx.fee_payer !== wallet) {
      throw new OrderRejectedError('signature_mismatch', 'That transaction was not paid for by the signed-in wallet');
    }
    const phoenixIxs = chainTx.instructions.filter((ix) => ix.program === PHOENIX_PROGRAM).map((ix) => ix.data);
    if (!ixData.length || !ixData.every((d) => phoenixIxs.includes(d))) {
      throw new OrderRejectedError('signature_mismatch', 'That transaction does not contain the Phoenix order sine built for this reference');
    }
  }
}
