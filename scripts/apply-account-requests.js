/**
 * Applies database/account-requests-schema.sql.
 * Idempotent: runs the SQL as-is (CREATE TABLE IF NOT EXISTS).
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "account-requests-schema.sql");

function statements(sql) {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
}

(async () => {
  const sql = fs.readFileSync(SCHEMA, "utf8");
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  for (const statement of statements(sql)) {
    await conn.query(statement);
    const m = statement.match(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i);
    if (m) console.log("created:", m[1]);
  }

  await conn.end();
  console.log("account requests schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});