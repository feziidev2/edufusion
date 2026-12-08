/**
 * Applies database/events-schema.sql.
 * Idempotent: every statement is CREATE TABLE IF NOT EXISTS.
 *
 * Usage: node scripts/apply-events.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "events-schema.sql");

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

  // Columns added after a table already exists.
  const [columns] = await conn.query("SHOW COLUMNS FROM academic_events LIKE 'is_demo'");
  if (!columns.length) {
    await conn.query("ALTER TABLE academic_events ADD COLUMN is_demo TINYINT(1) NOT NULL DEFAULT 0");
    console.log("added: academic_events.is_demo");
  }
  const [scopeColumn] = await conn.query("SHOW COLUMNS FROM academic_events LIKE 'class_scope_set'");
  if (!scopeColumn.length) {
    await conn.query("ALTER TABLE academic_events ADD COLUMN class_scope_set TINYINT(1) NOT NULL DEFAULT 0");
    console.log("added: academic_events.class_scope_set");
  }
  const [visibilityColumn] = await conn.query("SHOW COLUMNS FROM academic_events LIKE 'visibility'");
  if (!visibilityColumn.length) {
    await conn.query("ALTER TABLE academic_events ADD COLUMN visibility ENUM('Public', 'Staff Only') NOT NULL DEFAULT 'Public'");
    console.log("added: academic_events.visibility");
  }

  await conn.end();
  console.log("academic events schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
