/* eslint-disable no-console */
/**
 * E2E DB helper: run one SQL statement against the local e2e PGlite instance.
 *
 * Trợ giúp DB e2e: chạy một câu lệnh SQL trên phiên PGlite cục bộ (cổng E2E_DB_PORT, mặc định 5435).
 * Usage / Cách dùng: node .e2e/db.mjs "UPDATE ..."  (or pipe via stdin)
 */
import pg from "pg";

const DB_PORT = Number(process.env.E2E_DB_PORT ?? 5435);

let statement = process.argv[2];
if (!statement) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  statement = Buffer.concat(chunks).toString("utf8").trim();
}

const client = new pg.Client({
  host: "127.0.0.1",
  port: DB_PORT,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  connectionTimeoutMillis: 8000,
});
await client.connect();
try {
  const res = await client.query(statement);
  if (res.rows?.length) {
    console.log(JSON.stringify(res.rows, null, 1));
  } else {
    console.log(JSON.stringify({ rowCount: res.rowCount ?? 0 }));
  }
} finally {
  await client.end();
}