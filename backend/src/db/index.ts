import { mkdirSync } from 'node:fs';
import { PGlite, type Transaction as PgliteTx } from '@electric-sql/pglite';
import pg from 'pg';

/** Minimal database surface used by the service. Works for PGlite and node-postgres. */
export interface Db {
  readonly kind: 'pglite' | 'postgres';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run one or more statements with no parameters (used for migrations). */
  exec(sql: string): Promise<void>;
  /**
   * Run fn inside one transaction. Inside fn use only the tx handle: on PGlite the
   * outer handle waits for the transaction to finish, so using it would deadlock.
   */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  /**
   * A handle whose every query runs as the restricted role `sine_app` with
   * app.user_id set, so the row-level security policies apply to that user.
   */
  asUser(userId: string): Db;
  close(): Promise<void>;
}

/** Role used for per-user queries; created in migration 0003. RLS applies to it. */
export const APP_ROLE = 'sine_app';
const SCOPE_SQL = `select set_config('app.user_id', $1, true), set_config('role', '${APP_ROLE}', true)`;

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** A handle bound to an open transaction (no nested transactions; asUser re-scopes in place). */
class TxDb implements Db {
  constructor(
    readonly kind: 'pglite' | 'postgres',
    private readonly q: Queryable,
    private readonly execFn: (sql: string) => Promise<void>,
  ) {}
  async query<T>(sql: string, params: unknown[] = []) {
    const res = await this.q.query(sql, params);
    return { rows: res.rows as T[] };
  }
  async exec(sql: string) {
    await this.execFn(sql);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return fn(this); // already inside one
  }
  asUser(userId: string): Db {
    const scoped = new TxDb(this.kind, this.q, this.execFn);
    const ready = this.q.query(SCOPE_SQL, [userId]);
    return new LazyScopedTx(scoped, ready);
  }
  async close() {
    throw new Error('close() inside a transaction');
  }
}

/** Waits for the scope statement before the first query of a re-scoped transaction handle. */
class LazyScopedTx implements Db {
  readonly kind;
  constructor(
    private readonly inner: TxDb,
    private readonly ready: Promise<unknown>,
  ) {
    this.kind = inner.kind;
  }
  async query<T>(sql: string, params?: unknown[]) {
    await this.ready;
    return this.inner.query<T>(sql, params);
  }
  async exec(sql: string) {
    await this.ready;
    return this.inner.exec(sql);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    await this.ready;
    return fn(this);
  }
  asUser(userId: string) {
    return this.inner.asUser(userId);
  }
  async close() {
    throw new Error('close() inside a transaction');
  }
}

/** Every query and transaction on this handle is scoped to one user (see Db.asUser). */
class UserScopedDb implements Db {
  readonly kind;
  constructor(
    private readonly root: Db,
    private readonly userId: string,
  ) {
    this.kind = root.kind;
  }
  query<T>(sql: string, params: unknown[] = []) {
    return this.root.transaction(async (tx) => {
      await tx.query(SCOPE_SQL, [this.userId]);
      return tx.query<T>(sql, params);
    });
  }
  async exec(sql: string) {
    await this.root.transaction(async (tx) => {
      await tx.query(SCOPE_SQL, [this.userId]);
      await tx.exec(sql);
    });
  }
  transaction<T>(fn: (tx: Db) => Promise<T>) {
    return this.root.transaction(async (tx) => {
      await tx.query(SCOPE_SQL, [this.userId]);
      return fn(tx);
    });
  }
  asUser(userId: string): Db {
    return new UserScopedDb(this.root, userId);
  }
  async close() {
    // the root owns the connection
  }
}

class PgliteDb implements Db {
  readonly kind = 'pglite' as const;
  constructor(private readonly pg: PGlite) {}
  async query<T>(sql: string, params: unknown[] = []) {
    const res = await this.pg.query<T>(sql, params as never[]);
    return { rows: res.rows };
  }
  async exec(sql: string) {
    await this.pg.exec(sql);
  }
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.pg.transaction(async (tx: PgliteTx) =>
      fn(
        new TxDb(
          'pglite',
          { query: (sql, params) => tx.query(sql, params as never[]) },
          async (sql) => {
            await tx.exec(sql);
          },
        ),
      ),
    );
  }
  asUser(userId: string): Db {
    return new UserScopedDb(this, userId);
  }
  async close() {
    await this.pg.close();
  }
}

class PostgresDb implements Db {
  readonly kind = 'postgres' as const;
  constructor(private readonly pool: pg.Pool) {}
  async query<T>(sql: string, params: unknown[] = []) {
    const res = await this.pool.query(sql, params);
    return { rows: res.rows as T[] };
  }
  async exec(sql: string) {
    await this.pool.query(sql);
  }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await fn(
        new TxDb(
          'postgres',
          { query: (sql, params) => client.query(sql, params) },
          async (sql) => {
            await client.query(sql);
          },
        ),
      );
      await client.query('commit');
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  asUser(userId: string): Db {
    return new UserScopedDb(this, userId);
  }
  async close() {
    await this.pool.end();
  }
}

export interface OpenDbOptions {
  databaseUrl?: string;
  /** TLS for databaseUrl: auto (whatever the URL's sslmode says), off, require (verified) or no-verify. */
  databaseSsl?: string;
  /** Pool size for databaseUrl (default 5). */
  poolMax?: number;
  /** PGlite data dir, or "memory". Ignored when databaseUrl is set. */
  pgliteDir?: string;
  /** Where to report errors on idle pooled connections (default console.error). */
  onPoolError?: (err: Error) => void;
}

export type DatabaseSsl = 'auto' | 'off' | 'require' | 'no-verify';

export function parseDatabaseSsl(value: string | undefined): DatabaseSsl {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '' || v === 'auto') return 'auto';
  if (['off', 'false', '0', 'disable'].includes(v)) return 'off';
  if (['require', 'true', '1', 'on', 'verify-full'].includes(v)) return 'require';
  if (['no-verify', 'noverify', 'allow-self-signed'].includes(v)) return 'no-verify';
  throw new Error(`DATABASE_SSL must be auto, off, require or no-verify (got "${value}")`);
}

/**
 * node-postgres pool settings. An explicit DATABASE_SSL wins over the URL's own sslmode, which is
 * removed (node-postgres lets the connection string override the ssl option otherwise; it also
 * reads sslmode=require as verify-full, which fails on hosts with self-signed certificates).
 * Railway's private network URL needs no TLS, so the default leaves the URL as it is.
 */
export function pgPoolConfig(databaseUrl: string, opts: { ssl?: DatabaseSsl; max?: number } = {}): pg.PoolConfig {
  const ssl = opts.ssl ?? 'auto';
  let connectionString = databaseUrl;
  let sslOption: pg.PoolConfig['ssl'];
  if (ssl !== 'auto') {
    const u = new URL(databaseUrl);
    for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) u.searchParams.delete(k);
    connectionString = u.toString();
    sslOption = ssl === 'off' ? false : { rejectUnauthorized: ssl === 'require' };
  }
  return {
    connectionString,
    ...(sslOption !== undefined ? { ssl: sslOption } : {}),
    max: opts.max && opts.max > 0 ? opts.max : 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
  };
}

export async function openDb(opts: OpenDbOptions): Promise<Db> {
  if (opts.databaseUrl) {
    const pool = new pg.Pool(pgPoolConfig(opts.databaseUrl, { ssl: parseDatabaseSsl(opts.databaseSsl), max: opts.poolMax }));
    // An idle client can drop (database restart, network blip). Without a listener the pool's
    // 'error' event would crash the process; the pool replaces the client on the next query.
    pool.on('error', opts.onPoolError ?? ((err) => console.error(`[sine] idle database connection error: ${err.message}`)));
    return new PostgresDb(pool);
  }
  const dir = opts.pgliteDir ?? 'memory';
  if (dir === 'memory') return new PgliteDb(new PGlite());
  mkdirSync(dir, { recursive: true });
  const instance = new PGlite(dir);
  await instance.waitReady;
  return new PgliteDb(instance);
}

/** Postgres numeric and bigint come back as strings; this reads them as numbers. */
export const n = (v: unknown): number => (v === null || v === undefined ? NaN : Number(v));
export const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
export const iso = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
