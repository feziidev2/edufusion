/**
 * Applies database/fee-payments-schema.sql.
 * Idempotent: every statement is CREATE TABLE IF NOT EXISTS.
 *
 * Usage: node scripts/apply-fee-payments.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "fee-payments-schema.sql");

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

  // A marker on the shared invoice table, so the sample invoices can be
  // removed without touching a real one.
  const [columns] = await conn.query("SHOW COLUMNS FROM fee_invoices LIKE 'is_demo'");
  if (!columns.length) {
    await conn.query("ALTER TABLE fee_invoices ADD COLUMN is_demo TINYINT(1) NOT NULL DEFAULT 0");
    console.log("added: fee_invoices.is_demo");
  }
  const [requestColumns] = await conn.query("SHOW COLUMNS FROM fee_payment_requests LIKE 'is_demo'");
  if (!requestColumns.length) {
    await conn.query("ALTER TABLE fee_payment_requests ADD COLUMN is_demo TINYINT(1) NOT NULL DEFAULT 0");
    console.log("added: fee_payment_requests.is_demo");
  }

  await conn.end();
  console.log("fee payments schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
