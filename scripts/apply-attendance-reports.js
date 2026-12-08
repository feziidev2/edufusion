/**
 * Applies attendance reports and student attendance correction schemas.
 * Idempotent: every statement is CREATE TABLE IF NOT EXISTS.
 *
 * Usage: node scripts/apply-attendance-reports.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMAS = [
  path.join(ROOT, "database", "attendance-reports-schema.sql"),
  path.join(ROOT, "database", "student-attendance-corrections-schema.sql"),
  path.join(ROOT, "database", "staff-manual-attendance-schema.sql"),
];

function statements(sql) {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  for (const schema of SCHEMAS) {
    for (const statement of statements(fs.readFileSync(schema, "utf8"))) {
      await conn.query(statement);
      const match = statement.match(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i);
      if (match) console.log("created:", match[1]);
    }
  }

  await conn.end();
  console.log("attendance reports schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
