/**
 * Wallet sign-in. The wallet is the identity: no email, no password.
 *
 * 1. POST /auth/nonce gives a one-time message (Sign-In-With-Solana style) for a wallet.
 * 2. The wallet signs the exact message bytes (ed25519, signMessage) and POST /auth/verify
 *    sends the signature. The public key is the wallet address itself (base58, 32 bytes).
 * 3. sine returns an opaque bearer token. Only its SHA-256 hash is stored.
 *
 * Signing the message cannot move funds: it is not a transaction.
 */
import { createHash, createPublicKey, randomBytes, verify as edVerify } from 'node:crypto';
import type { Db } from '../db/index.js';
import { iso } from '../db/index.js';
import { base58Decode } from './base58.js';

export const NONCE_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 7 * 24 * 3600_000;
const NONCE_PRUNE_EVERY_MS = 5 * 60_000;

export class AuthError extends Error {
  constructor(
    public readonly code: 'invalid_wallet' | 'invalid_nonce' | 'invalid_signature' | 'unauthorized',
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface AuthUser {
  id: string;
  wallet: string;
}

export interface AuthOptions {
  /** Shown in the sign-in message, e.g. "sine.app" or "localhost:8787". */
  domain: string;
  now?: () => Date;
  /** Called once when a wallet signs in for the first time (create settings, paper account). */
  onNewUser?: (db: Db, user: AuthUser) => Promise<void>;
}

/** Decode a Solana address to its 32-byte ed25519 public key, or throw invalid_wallet. */
export function walletPublicKey(wallet: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(wallet);
  } catch {
    throw new AuthError('invalid_wallet', 'Wallet address is not valid base58');
  }
  if (bytes.length !== 32) throw new AuthError('invalid_wallet', 'Wallet address must decode to 32 bytes');
  return bytes;
}

/** Verify an ed25519 signature of message by the wallet's key. */
export function verifyWalletSignature(wallet: string, message: string, signature: Uint8Array): boolean {
  const pub = walletPublicKey(wallet);
  if (signature.length !== 64) return false;
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pub).toString('base64url') },
    format: 'jwk',
  });
  return edVerify(null, Buffer.from(message, 'utf8'), key, signature);
}

/** Signatures may come base58 (Solana convention) or base64 (what many wallet adapters return as bytes). */
export function decodeSignature(sig: string, encoding?: 'base58' | 'base64'): Uint8Array {
  const enc = encoding ?? (/[+/=]/.test(sig) ? 'base64' : 'base58');
  try {
    return enc === 'base64' ? new Uint8Array(Buffer.from(sig, 'base64')) : base58Decode(sig);
  } catch {
    throw new AuthError('invalid_signature', `Signature is not valid ${enc}`);
  }
}

export function signInMessage(p: { domain: string; wallet: string; nonce: string; issuedAt: string; expiresAt: string }): string {
  return [
    `${p.domain} wants you to sign in with your Solana account:`,
    p.wallet,
    '',
    'Sign in to sine. This is not a transaction: it cannot move funds and costs no fees.',
    '',
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
    `Expiration Time: ${p.expiresAt}`,
  ].join('\n');
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class AuthService {
  private readonly now: () => Date;
  constructor(
    private readonly db: Db,
    private readonly opts: AuthOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  async createNonce(wallet: string) {
    walletPublicKey(wallet);
    const nonce = randomBytes(16).toString('hex');
    const issued = this.now();
    const expires = new Date(issued.getTime() + NONCE_TTL_MS);
    const message = signInMessage({
      domain: this.opts.domain,
      wallet,
      nonce,
      issuedAt: issued.toISOString(),
      expiresAt: expires.toISOString(),
    });
    await this.db.query(
      `insert into auth_nonces (nonce, wallet_address, message, created_at, expires_at) values ($1, $2, $3, $4, $5)`,
      [nonce, wallet, message, issued.toISOString(), expires.toISOString()],
    );
    await this.pruneNonces(issued);
    return { nonce, message, expires_at: expires.toISOString() };
  }

  private lastPrune = 0;

  /** Delete expired nonces, at most once every few minutes. Never fails a sign-in. */
  private async pruneNonces(now: Date) {
    if (Date.now() - this.lastPrune < NONCE_PRUNE_EVERY_MS) return;
    this.lastPrune = Date.now();
    await this.db.query(`delete from auth_nonces where expires_at < $1`, [now.toISOString()]).catch(() => {});
  }

  async verify(wallet: string, nonce: string, signature: string, encoding?: 'base58' | 'base64') {
    walletPublicKey(wallet);
    const sig = decodeSignature(signature, encoding);
    const now = this.now();
    // Single use: claim the nonce atomically before checking the signature.
    const { rows } = await this.db.query<{ message: string }>(
      `update auth_nonces set used_at = $3
       where nonce = $1 and wallet_address = $2 and used_at is null and expires_at > $3
       returning message`,
      [nonce, wallet, now.toISOString()],
    );
    const row = rows[0];
    if (!row) throw new AuthError('invalid_nonce', 'Nonce is unknown, expired, already used, or for another wallet');
    if (!verifyWalletSignature(wallet, row.message, sig)) {
      throw new AuthError('invalid_signature', 'Signature does not match the sign-in message for this wallet');
    }

    const user = await this.db.transaction(async (tx) => {
      const existing = await tx.query<{ id: string }>(`select id from users where wallet_address = $1`, [wallet]);
      if (existing.rows[0]) return { user: { id: existing.rows[0].id, wallet }, created: false };
      const ins = await tx.query<{ id: string }>(
        `insert into users (wallet_address, created_at) values ($1, $2) returning id`,
        [wallet, now.toISOString()],
      );
      const u = { id: ins.rows[0]!.id, wallet };
      await this.opts.onNewUser?.(tx, u);
      return { user: u, created: true };
    });

    const token = randomBytes(32).toString('base64url');
    const expires = new Date(now.getTime() + SESSION_TTL_MS);
    await this.db.query(
      `insert into sessions (token_hash, user_id, created_at, expires_at) values ($1, $2, $3, $4)`,
      [sha256(token), user.user.id, now.toISOString(), expires.toISOString()],
    );
    return { token, expires_at: expires.toISOString(), user: user.user, new_user: user.created };
  }

  /** Resolve a bearer token to its user, or null. */
  async authenticate(token: string): Promise<AuthUser | null> {
    const { rows } = await this.db.query<{ id: string; wallet_address: string; expires_at: unknown }>(
      `select u.id, u.wallet_address, s.expires_at from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.revoked_at is null`,
      [sha256(token)],
    );
    const r = rows[0];
    if (!r || new Date(iso(r.expires_at)!).getTime() <= this.now().getTime()) return null;
    return { id: r.id, wallet: r.wallet_address };
  }

  async revoke(token: string) {
    await this.db.query(`update sessions set revoked_at = now() where token_hash = $1`, [sha256(token)]);
  }
}
