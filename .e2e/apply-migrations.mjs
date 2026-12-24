/* eslint-disable no-console */
// apply-migrations.mjs — apply prisma/migrations/*/migration.sql to the
// throwaway PGlite DB over the node-pg wire protocol.
//
// Why not `prisma migrate deploy`: the Prisma CLI/Rust engine cannot connect to
// pglite-socket on this host (P1001 "Can't reach database server"), while the
// plain node-pg client connects fine (the app itself uses @prisma/adapter-pg).
// Applying the migration SQL in sorted order reproduces the exact schema.
//
// Idempotency: a `_e2e_applied_migrations` bookkeeping table tracks which
// migration names ran; re-running skips them. Each run normally starts from a
// fresh mktemp DB anyway, so this is belt-and-braces.
//
// Usage: node .e2e/apply-migrations.mjs   (honours E2E_DB_PORT, default 5435)
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';

const MIGRATIONS_DIR = new URL('../prisma/migrations/', import.meta.url);
const client = new pg.Client({
  host: '127.0.0.1',
  port: Number(process.env.E2E_DB_PORT ?? 5435),
  user: 'postgres',
  password: 'postgres',
  database: 'postgres',
  connectionTimeoutMillis: 8000,
});
await client.connect();
try {
  await client.query(`CREATE TABLE IF NOT EXISTS "_e2e_applied_migrations" (
    name text PRIMARY KEY,
    checksum text NOT NULL,
    "appliedAt" timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = new Set(
    (await client.query('SELECT name FROM "_e2e_applied_migrations"')).rows.map((r) => r.name),
  );
  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  let count = 0;
  for (const name of dirs) {
    if (applied.has(name)) continue;
    const file = new URL(`${name}/migration.sql`, MIGRATIONS_DIR);
    let sql;
    try {
      sql = readFileSync(file, 'utf8');
    } catch {
      continue; // migration dir without migration.sql — nothing to apply
    }
    const checksum = createHash('sha256').update(sql).digest('hex');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO "_e2e_applied_migrations" (name, checksum) VALUES ($1, $2)',
        [name, checksum],
      );
      await client.query('COMMIT');
      count += 1;
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`migration ${name} failed: ${err.message}`);
    }
  }
  console.log(`MIGRATIONS OK — applied ${count} of ${dirs.length} (skipped ${applied.size} already applied)`);
} finally {
  await client.end();
}