/**
 * Print Fee Vouchers - Student Vouchers schema.
 *
 * Creates fee_vouchers: the bookkeeping half of voucher printing.
 * One voucher per invoice (unique invoice_id) - a reprint reuses the
 * SAME voucher number with a fresh balance / as-of stamp recorded on
 * the row. Printing a voucher NEVER touches fee_charges, fee_invoices,
 * fee_payments or the ledger: this table only remembers what was
 * printed, how often, and in what state the books were last time.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-print-fee-vouchers.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
    multipleStatements: true,
  });

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_vouchers (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      voucher_no VARCHAR(24) NOT NULL DEFAULT '',
      invoice_id BIGINT UNSIGNED NOT NULL,
      invoice_no VARCHAR(32) NOT NULL,
      admission_no VARCHAR(32) NOT NULL,
      student_name VARCHAR(160) NOT NULL,
      copies TINYINT UNSIGNED NOT NULL DEFAULT 1,
      print_count INT UNSIGNED NOT NULL DEFAULT 0,
      last_printed_at DATETIME NULL,
      last_printed_by VARCHAR(120) NULL,
      last_outstanding DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      last_layout VARCHAR(30) NOT NULL DEFAULT 'Standard',
      created_by VARCHAR(120) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_fee_voucher_invoice (invoice_id),
      KEY idx_fee_voucher_no (voucher_no),
      KEY idx_fee_voucher_admission (admission_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'fee_vouchers'",
  );
  console.log(rows[0].n ? "exists: fee_vouchers" : "MISSING: fee_vouchers");

  await conn.end();
  console.log("print fee vouchers applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
