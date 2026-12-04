import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';

/**
 * Runs only with TEST_DATABASE_URL set (a real Postgres server, not PGlite); skipped offline.
 *   TEST_DATABASE_URL=postgres://... [TEST_DATABASE_SSL=no-verify] npx vitest run test/postgres.test.ts
 * It applies the migrations and creates two users with wallets prefixed "pgtest-", which it deletes after.
 */
const url = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!url)('real Postgres (TEST_DATABASE_URL)', () => {
  let db: Db;
  let a = '';
  let b = '';
  const tag = `pgtest-${Date.now()}`;

  beforeAll(async () => {
    db = await openDb({ databaseUrl: url, databaseSsl: process.env.TEST_DATABASE_SSL });
    expect(db.kind).toBe('postgres');
  });

  afterAll(async () => {
    if (!db) return;
    await db.query(`delete from users where wallet_address like 'pgtest-%'`);
    await db.close();
  });

  it('applies migrations, concurrently and idempotently', async () => {
    // Two runners at once, as during a rolling deploy: neither fails and no file is applied twice.
    const [x, y] = await Promise.all([migrate(db), migrate(db)]);
    expect(new Set([...x, ...y]).size).toBe(x.length + y.length);
    expect(await migrate(db)).toEqual([]);
    const { rows } = await db.query<{ name: string }>('select name from schema_migrations order by name');
    expect(rows.map((r) => r.name)).toContain('0004_agent_messages_digests.sql');
  });

  it('the connecting role can switch to sine_app, and RLS limits it to one user', async () => {
    const { rows } = await db.query<{ id: string; wallet_address: string }>(
      `insert into users (wallet_address) values ($1), ($2) returning id, wallet_address`,
      [`${tag}-a`, `${tag}-b`],
    );
    a = rows.find((r) => r.wallet_address.endsWith('-a'))!.id;
    b = rows.find((r) => r.wallet_address.endsWith('-b'))!.id;
    await db.query(
      `insert into positions (user_id, market, side, size, entry_price, leverage, adapter) values ($1, 'SOL', 'long', 1, 100, 2, 'paper'), ($2, 'BTC', 'short', 1, 100, 2, 'paper')`,
      [a, b],
    );
    const asA = db.asUser(a);
    expect((await asA.query<{ r: string }>(`select current_user as r`)).rows[0]!.r).toBe('sine_app');
    expect((await asA.query<{ market: string }>(`select market from positions`)).rows).toEqual([{ market: 'SOL' }]);
    expect((await asA.query<{ wallet_address: string }>(`select wallet_address from users`)).rows).toEqual([{ wallet_address: `${tag}-a` }]);
    await expect(
      asA.query(`insert into positions (user_id, market, side, size, entry_price, leverage, adapter) values ($1, 'ETH', 'long', 1, 1, 1, 'paper')`, [b]),
    ).rejects.toThrow(/row-level security/);
    await expect(asA.query(`select * from auth_nonces`)).rejects.toThrow(/permission denied/);
  });

  it('role and user id do not leak to other pooled connections', async () => {
    const asA = db.asUser(a);
    await Promise.all(Array.from({ length: 8 }, () => asA.query('select 1')));
    const after = await Promise.all(
      Array.from({ length: 8 }, () => db.query<{ r: string; uid: string | null }>(`select current_user as r, nullif(current_setting('app.user_id', true), '') as uid`)),
    );
    for (const res of after) {
      expect(res.rows[0]!.r).not.toBe('sine_app');
      expect(res.rows[0]!.uid).toBeNull();
    }
  });

  it('a failed transaction rolls back and leaves the pool usable', async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.query(`insert into users (wallet_address) values ($1)`, [`${tag}-rollback`]);
        await tx.query('select 1/0');
      }),
    ).rejects.toThrow();
    const { rows } = await db.query(`select 1 from users where wallet_address = $1`, [`${tag}-rollback`]);
    expect(rows).toEqual([]);
    expect((await db.query<{ ok: number }>('select 1 as ok')).rows[0]!.ok).toBe(1);
  });
});
