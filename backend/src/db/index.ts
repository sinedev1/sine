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
  /** PGlite data dir, or "memory". Ignored when databaseUrl is set. */
  pgliteDir?: string;
}

export async function openDb(opts: OpenDbOptions): Promise<Db> {
  if (opts.databaseUrl) {
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 5 });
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
