/**
 * The live trade record from the venue's own position history (Phoenix). Read-only: public GET
 * requests, no keys, nothing signed or sent.
 *
 *   npx tsx scripts/trade-record.ts dry <wallet>          what the record would hold for a wallet (no database)
 *   npx tsx scripts/trade-record.ts fixtures <wallet>     record history responses into fixtures/phoenix-history
 *   npx tsx scripts/trade-record.ts run [<wallet>]        import into the database (DATABASE_URL or PGLITE_DIR);
 *                                                         every user with a live row, or one wallet. Idempotent.
 *
 * `run` opens the database itself: with PGlite, stop the server that uses the same directory first.
 */
import path from 'node:path';
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { fromVenueSummary, heldLabel } from '../src/record/math.js';
import { TradeRecordService } from '../src/record/service.js';
import { BACKEND_ROOT } from '../src/config.js';

export const HISTORY_FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'phoenix-history');

const [cmd, wallet] = process.argv.slice(2);
const short = (w: string) => `${w.slice(0, 4)}...${w.slice(-4)}`;

if (cmd === 'dry' && wallet) {
  const client = new PhoenixClient({ mode: 'live', fixturesDir: HISTORY_FIXTURES_DIR });
  const record = new TradeRecordService({ db: null as never, now: () => new Date(), venue: client });
  const history = await record.venueHistory(wallet, { maxPages: 2, since: Date.now() - 90 * 86400_000, open: true });
  const closed = history.filter((v) => v.status === 'closed');
  const exact = closed.filter((v) => v.terms.quality === 'exact');
  const net = exact.reduce((s, v) => s + (v.terms.net_usd ?? 0), 0);
  console.log(`${short(wallet)}: ${history.length - closed.length} open, ${closed.length} closed read (${exact.length} exact), net of exact ${net.toFixed(4)} USD`);
  for (const v of closed.slice(0, 8)) {
    const held = v.closed_at ? heldLabel(new Date(v.closed_at).getTime() - new Date(v.opened_at).getTime()) : '';
    console.log(
      `  ${v.market.padEnd(8)} ${v.side.padEnd(5)} held ${held.padEnd(8)} entry ${v.entry_price} exit ${v.exit_price} gross ${v.terms.gross_usd} fees ${v.terms.fees_usd} funding ${v.terms.funding_usd} net ${v.terms.net_usd} ${v.terms.quality}${v.close_kind ? ` (${v.close_kind})` : ''}`,
    );
  }
} else if (cmd === 'fixtures' && wallet) {
  const client = new PhoenixClient({ mode: 'live', fixturesDir: HISTORY_FIXTURES_DIR, record: true });
  await client.positionHistory(wallet, { status: 'open', limit: 50 });
  const closed = await client.positionHistory(wallet, { status: 'closed', limit: 50 });
  const withSteps = closed.data.slice(0, 3);
  for (const p of withSteps) await client.positionEvents(wallet, p.positionId);
  console.log(`recorded history for ${short(wallet)}: ${closed.data.length} closed, events of ${withSteps.length}`);
  for (const p of closed.data.slice(0, 3)) console.log(' ', p.positionId, fromVenueSummary(p)?.terms);
} else if (cmd === 'run') {
  const db = await openDb({ databaseUrl: config.databaseUrl, databaseSsl: config.databaseSsl, pgliteDir: config.pgliteDir });
  await migrate(db);
  const client = new PhoenixClient({ mode: 'live', fixturesDir: HISTORY_FIXTURES_DIR });
  const record = new TradeRecordService({ db, now: () => new Date(), venue: client, live: true, logger: (m) => console.log(m) });
  const { rows } = wallet
    ? await db.query<{ id: string; wallet_address: string }>(`select id, wallet_address from users where wallet_address = $1`, [wallet])
    : await db.query<{ id: string; wallet_address: string }>(
        `select distinct u.id, u.wallet_address from users u join positions p on p.user_id = u.id where p.adapter = 'phoenix'`,
      );
  for (const u of rows) {
    const r = await record.reconcile(u.id, u.wallet_address, { backfill: true });
    console.log(`${short(u.wallet_address)}: read ${r.read}, matched ${r.matched}, exact ${r.exact}, imported ${r.imported}, events ${r.events}`);
    await new Promise((res) => setTimeout(res, 600));
  }
  await db.close();
} else {
  console.log('usage: tsx scripts/trade-record.ts dry <wallet> | fixtures <wallet> | run [<wallet>]');
  process.exit(1);
}
