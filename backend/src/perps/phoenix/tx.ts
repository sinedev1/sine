/**
 * Builds UNSIGNED Phoenix transactions for the user's wallet to sign and send.
 *
 * - The wallet is the fee payer and the only signer sine asks for (registration also needs
 *   Phoenix's onboarder signature, which Phoenix's own API adds when the client submits it).
 * - Nothing here signs, and nothing here sends. The Rise SDK client is created without an RPC
 *   URL, so even its own send helpers have nowhere to send to; RPC access is the read-only
 *   SolanaReader (blockhash, simulation, reading back a reported signature).
 * - Instructions come from Ellipsis Labs' Rise SDK (@ellipsis-labs/rise, pinned), which needs one
 *   HTTP read of Phoenix's exchange snapshot for market accounts and lot sizes.
 */
import {
  OrderFlags,
  PHOENIX_PROGRAM_ADDRESS,
  Side as PhoenixSide,
  createPhoenixClient,
  type Authority,
  type PhoenixClient as RiseClient,
} from '@ellipsis-labs/rise';
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash as KitBlockhash,
  type Instruction,
} from '@solana/kit';
import { base58Encode } from '../../auth/base58.js';
import type { Side } from '../types.js';
import type { SimulationResult, SolanaReader } from './chain.js';
import { PHOENIX_API_URL } from './client.js';

export const PHOENIX_PROGRAM = String(PHOENIX_PROGRAM_ADDRESS);
/** Phoenix's default cross-margin account. sine trades only this one. */
export const CROSS_SUBACCOUNT = 0;

export interface BuiltPhoenixTx {
  /** Base64 wire transaction with empty signature slots. */
  transaction: string;
  /** Accounts that must sign, in order. The wallet is always first (fee payer). */
  signers: string[];
  blockhash: string;
  lastValidBlockHeight: string;
  /** Base58 data of each Phoenix program instruction, used to match the transaction the wallet reports at confirm. */
  phoenixIxData: string[];
}

export interface MarketOrderInput {
  authority: string;
  symbol: string;
  side: Side;
  /** Size in base units, already rounded down to the market's lot size. */
  baseUnits: string;
  /** Worst acceptable price; omitted = no limit. */
  priceLimitUsd?: string;
  reduceOnly?: boolean;
  subaccount?: number;
}

export class PhoenixTxBuilder {
  private rise: RiseClient | null = null;

  constructor(
    private readonly reader: SolanaReader,
    private readonly apiUrl: string = PHOENIX_API_URL,
  ) {}

  private client(): RiseClient {
    // No rpcUrl and no websocket: this client can build instructions and read Phoenix's API only.
    this.rise ??= createPhoenixClient({ apiUrl: this.apiUrl, ws: false, exchangeMetadata: { stream: false } });
    return this.rise;
  }

  async marketOrder(input: MarketOrderInput): Promise<BuiltPhoenixTx> {
    const c = this.client();
    const orderPacket = await c.orderPackets.buildMarketOrderPacket({
      symbol: input.symbol,
      side: input.side === 'long' ? PhoenixSide.Bid : PhoenixSide.Ask,
      baseUnits: input.baseUnits,
      ...(input.priceLimitUsd ? { priceLimitUsd: input.priceLimitUsd } : {}),
      ...(input.reduceOnly ? { orderFlags: OrderFlags.ReduceOnly } : {}),
    });
    const ix = await c.ixs.placeMarketOrder({
      authority: input.authority as Authority,
      symbol: input.symbol as never,
      orderPacket,
      traderPdaIndex: 0,
      traderSubaccountIndex: input.subaccount ?? CROSS_SUBACCOUNT,
    });
    return this.compile(input.authority, [ix as unknown as Instruction]);
  }

  /** Deposit USDC from the wallet into its Phoenix cross-margin account. amount in USDC native units (6 decimals). */
  async deposit(authority: string, amount: bigint): Promise<BuiltPhoenixTx> {
    const dep = await this.client().ixs.buildDepositIxs({
      authority: authority as Authority,
      amount,
      traderPdaIndex: 0,
      traderSubaccountIndex: CROSS_SUBACCOUNT,
    });
    return this.compile(authority, dep.instructions as unknown as Instruction[]);
  }

  /**
   * Phoenix's no-referral registration instructions (POST /v1/exchange/build-register-ixs, a
   * builder that returns instructions and submits nothing), with the wallet as fee payer. The
   * resulting transaction also needs Phoenix's onboarder signature, which Phoenix adds when the
   * client submits the wallet-signed transaction to Phoenix. sine does not relay it.
   */
  async register(authority: string): Promise<BuiltPhoenixTx> {
    const built = await this.client()
      .api.exchange()
      .buildRegisterIxs({ traderAuthority: authority as Authority, txFeePayer: authority as Authority, maxPositions: 128 });
    const ixs: Instruction[] = built.instructions.map((ix) => ({
      programAddress: address(ix.programId),
      accounts: ix.keys.map((k) => ({
        address: address(k.pubkey),
        role: k.isSigner
          ? k.isWritable
            ? AccountRole.WRITABLE_SIGNER
            : AccountRole.READONLY_SIGNER
          : k.isWritable
            ? AccountRole.WRITABLE
            : AccountRole.READONLY,
      })),
      data: Uint8Array.from(ix.data),
    }));
    return this.compile(authority, ixs);
  }

  /** Read-only simulation of an unsigned transaction (sigVerify off). Sends nothing. */
  simulate(tx: BuiltPhoenixTx): Promise<SimulationResult> {
    return this.reader.simulate(tx.transaction);
  }

  private async compile(feePayer: string, body: Instruction[], computeUnits = 1_400_000): Promise<BuiltPhoenixTx> {
    const bh = await this.reader.latestBlockhash();
    const compiled = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(feePayer), m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: bh.blockhash as KitBlockhash, lastValidBlockHeight: bh.lastValidBlockHeight },
            m,
          ),
        (m) => appendTransactionMessageInstructions([...computeBudget(computeUnits), ...body], m),
      ),
    );
    const signers = Object.keys(compiled.signatures);
    if (signers[0] !== feePayer) throw new Error('Phoenix transaction compiled with an unexpected fee payer');
    return {
      transaction: getBase64EncodedWireTransaction(compiled),
      signers,
      blockhash: bh.blockhash,
      lastValidBlockHeight: bh.lastValidBlockHeight.toString(),
      phoenixIxData: body.filter((ix) => String(ix.programAddress) === PHOENIX_PROGRAM).map((ix) => base58Encode(Uint8Array.from(ix.data ?? []))),
    };
  }
}

const COMPUTE_BUDGET_PROGRAM = address('ComputeBudget111111111111111111111111111111');
/** Priority fee in micro-lamports per compute unit (1.4M CU x 5,000 = 0.000007 SOL). */
const PRIORITY_MICRO_LAMPORTS = 5_000n;

/** SetComputeUnitLimit and SetComputeUnitPrice: Phoenix orders need more than the 200k default. */
function computeBudget(units: number): Instruction[] {
  const limit = new Uint8Array(5);
  limit[0] = 2;
  new DataView(limit.buffer).setUint32(1, units, true);
  const price = new Uint8Array(9);
  price[0] = 3;
  new DataView(price.buffer).setBigUint64(1, PRIORITY_MICRO_LAMPORTS, true);
  return [
    { programAddress: COMPUTE_BUDGET_PROGRAM, accounts: [], data: limit },
    { programAddress: COMPUTE_BUDGET_PROGRAM, accounts: [], data: price },
  ];
}
