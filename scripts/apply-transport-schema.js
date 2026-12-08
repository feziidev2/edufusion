/**
 * Applies database/transport-schema.sql and makes room for transport
 * billing jobs on the shared fee_billing_jobs table.
 *
 * Usage: node scripts/apply-transport-schema.js
 *
 * Safe to re-run.
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "transport-schema.sql");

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

  const [nationalIdColumn] = await conn.query("SHOW COLUMNS FROM transport_assignments LIKE 'national_id'");
  if (!nationalIdColumn.length) {
    await conn.query("ALTER TABLE transport_assignments ADD COLUMN national_id VARCHAR(20) NULL COMMENT 'National ID for standalone riders' AFTER student_name, ADD INDEX idx_assign_national_id (national_id)");
    console.log("changed: transport_assignments.national_id");
  }

  const [assignmentStatus] = await conn.query("SHOW COLUMNS FROM transport_assignments LIKE 'status'");
  if (assignmentStatus[0] && !String(assignmentStatus[0].Type).includes("Cancelled")) {
    await conn.query("ALTER TABLE transport_assignments MODIFY COLUMN status ENUM('Active', 'Ended', 'Cancelled') NOT NULL DEFAULT 'Active'");
    console.log("changed: transport_assignments.status (Cancelled added)");
  }

  const [monthlyRouteColumn] = await conn.query("SHOW COLUMNS FROM fee_billing_jobs LIKE 'transport_route_id'");
  if (!monthlyRouteColumn.length) {
    await conn.query("ALTER TABLE fee_billing_jobs ADD COLUMN transport_route_id INT UNSIGNED NULL COMMENT 'Route selected for monthly transport billing' AFTER include_transport");
    console.log("changed: fee_billing_jobs.transport_route_id");
  }

  /* ---------------- the shared billing job kinds ---------------- */
  const [jobKind] = await conn.query("SHOW COLUMNS FROM fee_billing_jobs LIKE 'job_kind'");
  const kindType = jobKind[0] ? String(jobKind[0].Type) : "";
  if (kindType && !/Transport/.test(kindType)) {
    await conn.query(
      "ALTER TABLE fee_billing_jobs MODIFY COLUMN job_kind ENUM('Monthly', 'Custom', 'Transport') NOT NULL DEFAULT 'Monthly'",
    );
    console.log("changed: fee_billing_jobs.job_kind (Transport added)");
  }

  await conn.end();
  console.log("transport schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
