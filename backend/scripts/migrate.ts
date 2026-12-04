/** Apply database migrations: npm run migrate (uses DATABASE_URL, else local PGlite). */
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';

const db = await openDb({ databaseUrl: config.databaseUrl, databaseSsl: config.databaseSsl, poolMax: config.databasePoolMax, pgliteDir: config.pgliteDir });
try {
  const applied = await migrate(db);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
} finally {
  await db.close();
}
