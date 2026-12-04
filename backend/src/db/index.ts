import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

/** Minimal database surface used by the service. Works for PGlite and node-postgres. */
export interface Db {
  readonly kind: 'pglite' | 'postgres';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run one or more statements with no parameters (used for migrations). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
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
