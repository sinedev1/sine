import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT } from '../config.js';
import type { Db } from './index.js';

export const MIGRATIONS_DIR = path.join(BACKEND_ROOT, 'migrations');

/**
 * Applies plain SQL migrations from backend/migrations in filename order.
 * Each file runs once; applied names are recorded in schema_migrations.
 */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec(`
    create table if not exists schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );
  `);
  const done = new Set(
    (await db.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name),
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(path.join(dir, file), 'utf8');
    const record = `insert into schema_migrations (name) values ('${file.replace(/'/g, "''")}');`;
    try {
      if (db.kind === 'postgres') {
        // A pool hands each query to any client, so the whole file runs on one client inside
        // db.transaction. During a rolling deploy the old and new processes can migrate at once:
        // the advisory lock serializes them and the re-check skips a file the other one applied.
        const ran = await db.transaction(async (tx) => {
          await tx.query(`select pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`);
          const already = await tx.query('select 1 from schema_migrations where name = $1', [file]);
          if (already.rows.length > 0) return false;
          await tx.exec(`${sql}\n${record}`);
          return true;
        });
        if (!ran) continue;
      } else {
        await db.exec(`begin;\n${sql}\n${record}\ncommit;`);
      }
    } catch (err) {
      if (db.kind !== 'postgres') await db.exec('rollback;').catch(() => {});
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
    applied.push(file);
  }
  return applied;
}

/** Arbitrary constant key for the migration advisory lock ("sine" in ASCII). */
const MIGRATION_LOCK_KEY = 0x73696e65;
