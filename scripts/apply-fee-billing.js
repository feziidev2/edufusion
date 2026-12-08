/**
 * Applies database/fee-billing-schema.sql, and brings the SHARED fee
 * tables in line with the financial rules.
 *
 * Usage: node scripts/apply-fee-billing.js
 *
 * The shared tables are changed here, carefully and additively:
 *
 *   fee_invoices.status   -> Draft, Issued, Partially Paid, Paid, Overdue,
 *                             Voided. Existing rows are mapped, not dropped.
 *   fee_invoices          -> issued_at, issued_by, migration_reference,
 *                             tax_amount, is_opening
 *   fee_payments.status   -> Pending Verification, Posted, Rejected,
 *                             Reversed, Refunded. An existing ledger row is
 *                             a POSTED payment.
 *   fee_payments          -> posted_at, posted_by, notes
 *   fee_advances.status   -> Unallocated, Partially Allocated, Allocated
 *
 * Safe to re-run.
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "fee-billing-schema.sql");

function statements(sql) {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
}

async function addColumn(conn, table, column, definition) {
  const [rows] = await conn.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
  if (rows.length) return false;
  await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  console.log(`added: ${table}.${column}`);
  return true;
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

  /* ---------------- the shared invoice table ---------------- */
  const [invoiceStatus] = await conn.query("SHOW COLUMNS FROM fee_invoices LIKE 'status'");
  const currentStatus = invoiceStatus[0] ? String(invoiceStatus[0].Type) : "";
  if (!/Draft/.test(currentStatus)) {
    // Step one: widen the enum so the rows that are there today still fit.
    // The old values stay for one step, so nothing is truncated.
    await conn.query(
      `ALTER TABLE fee_invoices
         MODIFY COLUMN status ENUM('Unpaid', 'Partially Paid', 'Paid', 'Void', 'Draft', 'Issued', 'Overdue', 'Voided')
         NOT NULL DEFAULT 'Unpaid'`,
    );
    // Step two: map what is there today onto the new set.
    await conn.query("UPDATE fee_invoices SET status = 'Issued' WHERE status = 'Unpaid'");
    await conn.query("UPDATE fee_invoices SET status = 'Voided' WHERE status = 'Void'");
    // Step three: the final set, with the old values gone.
    await conn.query(
      `ALTER TABLE fee_invoices
         MODIFY COLUMN status ENUM('Draft', 'Issued', 'Partially Paid', 'Paid', 'Overdue', 'Voided')
         NOT NULL DEFAULT 'Draft'`,
    );
    console.log("changed: fee_invoices.status");
  }
  await addColumn(conn, "fee_invoices", "issued_at", "DATETIME NULL");
  await addColumn(conn, "fee_invoices", "issued_by", "VARCHAR(120) NULL");
  await addColumn(conn, "fee_invoices", "migration_reference", "VARCHAR(60) NULL");
  await addColumn(conn, "fee_invoices", "tax_amount", "DECIMAL(12,2) NOT NULL DEFAULT 0.00");
  await addColumn(conn, "fee_invoices", "is_opening", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumn(conn, "fee_invoices", "is_demo", "TINYINT(1) NOT NULL DEFAULT 0");

  /* ---------------- the shared payment ledger ---------------- */
  const [paymentStatus] = await conn.query("SHOW COLUMNS FROM fee_payments LIKE 'status'");
  if (!paymentStatus.length) {
    await conn.query(
      `ALTER TABLE fee_payments
         ADD COLUMN status ENUM('Pending Verification', 'Posted', 'Rejected', 'Reversed', 'Refunded')
         NOT NULL DEFAULT 'Posted'`,
    );
    console.log("added: fee_payments.status");
  }
  await addColumn(conn, "fee_payments", "posted_at", "DATETIME NULL");
  await addColumn(conn, "fee_payments", "posted_by", "VARCHAR(120) NULL");
  await addColumn(conn, "fee_payments", "notes", "VARCHAR(255) NULL");

  /* ---------------- advances ---------------- */
  const [advanceStatus] = await conn.query("SHOW COLUMNS FROM fee_advances LIKE 'status'");
  if (!advanceStatus.length) {
    await conn.query(
      `ALTER TABLE fee_advances
         ADD COLUMN status ENUM('Unallocated', 'Partially Allocated', 'Allocated') NOT NULL DEFAULT 'Unallocated'`,
    );
    console.log("added: fee_advances.status");
  }

  /* ---------------- billing jobs: custom runs and approvals ---------------- */
  await addColumn(conn, "fee_billing_jobs", "job_kind", "ENUM('Monthly', 'Custom') NOT NULL DEFAULT 'Monthly'");
  await addColumn(conn, "fee_billing_jobs", "reference", "VARCHAR(60) NULL COMMENT 'The one-time service reference of a custom run'");
  await addColumn(conn, "fee_billing_jobs", "fee_head", "VARCHAR(120) NULL");
  await addColumn(conn, "fee_billing_jobs", "approval_required", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumn(conn, "fee_billing_jobs", "approved_at", "DATETIME NULL");
  await addColumn(conn, "fee_billing_jobs", "approved_by", "VARCHAR(120) NULL");

  const [jobStatus] = await conn.query("SHOW COLUMNS FROM fee_billing_jobs LIKE 'status'");
  const jobStatusType = jobStatus[0] ? String(jobStatus[0].Type) : "";
  if (!/Pending Approval/.test(jobStatusType)) {
    await conn.query(
      `ALTER TABLE fee_billing_jobs
         MODIFY COLUMN status ENUM('Draft', 'Review', 'Pending Approval', 'Approved', 'Issued', 'Failed')
         NOT NULL DEFAULT 'Draft'`,
    );
    console.log("changed: fee_billing_jobs.status");
  }

  /* ---------------- the approval threshold for a custom fee ---------------- */
  await addColumn(
    conn,
    "fee_payment_settings",
    "custom_fee_approval_threshold",
    "DECIMAL(12,2) NOT NULL DEFAULT 10000.00",
  );

  /* ---------------- a marker on the shared fee head table ---------------- */
  await addColumn(conn, "fee_types", "is_demo", "TINYINT(1) NOT NULL DEFAULT 0");

  await conn.end();
  console.log("fee billing schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
