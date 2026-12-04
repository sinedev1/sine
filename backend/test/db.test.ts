import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';

const TABLES = [
  'users',
  'settings',
  'positions',
  'theses',
  'invalidations',
  'triggers',
  'agent_messages',
  'decisions',
  'user_memory',
  'market_stats',
  'market_snapshots',
  'reviews',
];

describe('migrations', () => {
  it('create every table in the data model and are idempotent', async () => {
    const db = await openDb({ pgliteDir: 'memory' });
    expect(await migrate(db)).toEqual(['0001_core_schema.sql', '0002_row_level_security.sql']);
    expect(await migrate(db)).toEqual([]);
    const { rows } = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const names = rows.map((r) => r.table_name);
    for (const t of TABLES) expect(names).toContain(t);
    await db.close();
  });

  it('keeps the brief field names on settings', async () => {
    const db = await openDb({ pgliteDir: 'memory' });
    await migrate(db);
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'settings'`,
    );
    const cols = rows.map((r) => r.column_name);
    for (const c of ['user_id', 'agent_enabled', 'checkins_enabled', 'notify_level', 'quiet_hours', 'max_leverage_nudge', 'hide_pnl', 'digest_cadence']) {
      expect(cols).toContain(c);
    }
    await db.close();
  });

  it('row-level security limits a non-owner role to its own wallet', async () => {
    const db = await openDb({ pgliteDir: 'memory' });
    await migrate(db);
    await db.query(`insert into users (wallet_address) values ('walletA'), ('walletB')`);
    const { rows } = await db.query<{ id: string; wallet_address: string }>(`select id, wallet_address from users`);
    const a = rows.find((r) => r.wallet_address === 'walletA')!;
    const b = rows.find((r) => r.wallet_address === 'walletB')!;
    await db.query(`insert into user_memory (user_id, key, value) values ($1, 'goal', 'a'), ($2, 'goal', 'b')`, [a.id, b.id]);
    await db.exec(`create role app_user; grant select on all tables in schema public to app_user;`);
    await db.exec(`set role app_user;`);
    await db.query(`select set_config('app.user_id', $1, false)`, [a.id]);
    expect((await db.query(`select wallet_address from users`)).rows).toEqual([{ wallet_address: 'walletA' }]);
    expect((await db.query(`select value from user_memory`)).rows).toEqual([{ value: 'a' }]);
    await db.close();
  });
});
