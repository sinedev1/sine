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
    try {
      await db.exec(
        `begin;\n${sql}\ninsert into schema_migrations (name) values ('${file.replace(/'/g, "''")}');\ncommit;`,
      );
    } catch (err) {
      await db.exec('rollback;').catch(() => {});
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
    applied.push(file);
  }
  return applied;
}
