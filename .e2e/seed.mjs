/* eslint-disable no-console */
import { readFileSync } from 'node:fs';
import pg from 'pg';

const sql = readFileSync(new URL('./seed.sql', import.meta.url), 'utf8');
const client = new pg.Client({
  host: '127.0.0.1', port: Number(process.env.E2E_DB_PORT ?? 5435), user: 'postgres', password: 'postgres',
  database: 'postgres', connectionTimeoutMillis: 8000,
});
await client.connect();
try {
  await client.query(sql);
  const r = await client.query(`SELECT
    (SELECT count(*) FROM "Company") AS companies,
    (SELECT count(*) FROM "User") AS users,
    (SELECT count(*) FROM "Project") AS projects,
    (SELECT count(*) FROM "Agent") AS agents,
    (SELECT count(*) FROM "Task") AS tasks,
    (SELECT count(*) FROM "AgentSession") AS sessions,
    (SELECT count(*) FROM "SessionTaskCheckin") AS checkins`);
  console.log('SEED OK', r.rows[0]);
} finally {
  await client.end();
}