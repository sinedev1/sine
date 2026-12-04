/**
 * Read-only Solana RPC access for the Phoenix adapter: a recent blockhash to build against,
 * read-only simulation, and reading a transaction the wallet reports it has sent.
 *
 * There is deliberately no send method here. The backend never signs or sends a transaction;
 * the user's wallet does both. simulateTransaction runs with sigVerify off against an unsigned
 * transaction and changes nothing on chain.
 */
import { createSolanaRpc, signature as toSignature, type Base64EncodedWireTransaction } from '@solana/kit';

export interface Blockhash {
  blockhash: string;
  lastValidBlockHeight: bigint;
}

export interface SimulationResult {
  ok: boolean;
  err: unknown;
  logs: string[];
  units_consumed: number | null;
}

/** A transaction as read back from chain, reduced to what confirmation checks need. */
export interface ChainTx {
  signature: string;
  slot: number;
  block_time: string | null;
  /** null = succeeded; otherwise the runtime error. */
  err: unknown;
  fee_payer: string;
  account_keys: string[];
  instructions: Array<{ program: string; data: string }>;
  logs: string[];
}

export type SignatureState = 'not_found' | 'processed' | 'confirmed' | 'finalized';

export interface SolanaReader {
  latestBlockhash(): Promise<Blockhash>;
  simulate(transactionBase64: string): Promise<SimulationResult>;
  signatureState(signature: string): Promise<{ state: SignatureState; err: unknown }>;
  getTransaction(signature: string): Promise<ChainTx | null>;
}

const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

export class RpcSolanaReader implements SolanaReader {
  private readonly rpc;

  constructor(rpcUrl: string) {
    this.rpc = createSolanaRpc(rpcUrl);
  }

  async latestBlockhash(): Promise<Blockhash> {
    const { value } = await this.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
  }

  async simulate(transactionBase64: string): Promise<SimulationResult> {
    const { value } = await this.rpc
      .simulateTransaction(transactionBase64 as Base64EncodedWireTransaction, {
        encoding: 'base64',
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: 'confirmed',
      })
      .send();
    return {
      ok: value.err === null,
      err: plain(value.err),
      logs: [...(value.logs ?? [])],
      units_consumed: value.unitsConsumed !== undefined && value.unitsConsumed !== null ? Number(value.unitsConsumed) : null,
    };
  }

  async signatureState(sig: string) {
    const { value } = await this.rpc.getSignatureStatuses([toSignature(sig)], { searchTransactionHistory: true }).send();
    const s = value[0];
    if (!s) return { state: 'not_found' as const, err: null };
    return { state: (s.confirmationStatus ?? 'processed') as SignatureState, err: plain(s.err) };
  }

  async getTransaction(sig: string): Promise<ChainTx | null> {
    const tx = await this.rpc
      .getTransaction(toSignature(sig), { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' })
      .send();
    if (!tx) return null;
    const msg = tx.transaction.message;
    const keys = [
      ...msg.accountKeys.map(String),
      ...(tx.meta?.loadedAddresses?.writable ?? []).map(String),
      ...(tx.meta?.loadedAddresses?.readonly ?? []).map(String),
    ];
    return {
      signature: sig,
      slot: Number(tx.slot),
      block_time: tx.blockTime !== null && tx.blockTime !== undefined ? new Date(Number(tx.blockTime) * 1000).toISOString() : null,
      err: plain(tx.meta?.err ?? null),
      fee_payer: keys[0] ?? '',
      account_keys: keys,
      instructions: msg.instructions.map((ix) => ({ program: keys[ix.programIdIndex] ?? '', data: String(ix.data) })),
      logs: [...(tx.meta?.logMessages ?? [])],
    };
  }
}
