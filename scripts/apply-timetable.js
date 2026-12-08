/**
 * Applies database/timetable-schema.sql.
 * Idempotent: every statement is CREATE TABLE IF NOT EXISTS.
 *
 * Usage: node scripts/apply-timetable.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "timetable-schema.sql");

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
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  for (const statement of statements(sql)) {
    await conn.query(statement);
    const match = statement.match(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i);
    if (match) console.log("created:", match[1]);
  }

  await conn.end();
  console.log("timetable schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
