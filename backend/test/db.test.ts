import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';

const TABLES = [
  'auth_nonces',
  'sessions',
  'paper_accounts',
  'pending_txs',
  'trigger_state',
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
  'agent_chat_messages',
  'agent_chat_usage',
  'position_views',
  'playbooks',
  'position_events',
  'watches',
  'app_opens',
];

describe('migrations', () => {
  it('create every table in the data model and are idempotent', async () => {
    const db = await openDb({ pgliteDir: 'memory' });
    expect(await migrate(db)).toEqual(['0001_core_schema.sql', '0002_row_level_security.sql', '0003_auth_paper_triggers.sql', '0004_agent_messages_digests.sql', '0005_agent_chat.sql', '0006_venue_positions.sql', '0007_agent_chat_cards.sql', '0008_position_views_rules.sql', '0009_trade_record.sql', '0010_watches_brief.sql', '0011_agent_memory.sql']);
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

  it('db.asUser() runs queries as the restricted role, so RLS limits rows to that user', async () => {
    const db = await openDb({ pgliteDir: 'memory' });
    await migrate(db);
    await db.query(`insert into users (wallet_address) values ('walletA'), ('walletB')`);
    const { rows } = await db.query<{ id: string; wallet_address: string }>(`select id, wallet_address from users`);
    const a = rows.find((r) => r.wallet_address === 'walletA')!;
    const b = rows.find((r) => r.wallet_address === 'walletB')!;
    await db.query(
      `insert into positions (user_id, market, side, size, entry_price, leverage, adapter) values ($1, 'SOL', 'long', 1, 100, 2, 'paper'), ($2, 'BTC', 'short', 1, 100, 2, 'paper')`,
      [a.id, b.id],
    );
    const asA = db.asUser(a.id);
    // No WHERE clause: RLS alone filters.
    expect((await asA.query<{ market: string }>(`select market from positions`)).rows).toEqual([{ market: 'SOL' }]);
    expect((await asA.query<{ wallet_address: string }>(`select wallet_address from users`)).rows).toEqual([{ wallet_address: 'walletA' }]);
    // Cannot write rows for another user.
    await expect(
      asA.query(`insert into positions (user_id, market, side, size, entry_price, leverage, adapter) values ($1, 'ETH', 'long', 1, 1, 1, 'paper')`, [b.id]),
    ).rejects.toThrow(/row-level security/);
    // Transactions on the scoped handle are scoped too, and the root handle is unaffected afterwards.
    const inTx = await asA.transaction((tx) => tx.query<{ n: number }>(`select count(*)::int as n from positions`));
    expect(inTx.rows[0]!.n).toBe(1);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from positions`)).rows[0]!.n).toBe(2);
    // Pre-login tables are not readable by the restricted role at all.
    await expect(asA.query(`select * from auth_nonces`)).rejects.toThrow(/permission denied/);
    await db.close();
  });
});
