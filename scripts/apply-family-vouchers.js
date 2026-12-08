/**
 * Print Fee Vouchers - Family Vouchers schema.
 *
 * Creates fee_family_vouchers: the bookkeeping of the FAMILY voucher
 * packet. One voucher per family (unique family_code) - a reprint
 * reissues the SAME voucher number over the family's CURRENT bills
 * with fresh balances and a new as-of stamp on the row. Printing a
 * family voucher never touches fee_charges, fee_invoices, fee_payments
 * or the ledger - it prints what the invoices already say.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-family-vouchers.js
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
    CREATE TABLE IF NOT EXISTS fee_family_vouchers (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      voucher_no VARCHAR(24) NOT NULL DEFAULT '',
      family_code VARCHAR(20) NOT NULL,
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      children_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
      copies TINYINT UNSIGNED NOT NULL DEFAULT 1,
      print_count INT UNSIGNED NOT NULL DEFAULT 0,
      last_printed_at DATETIME NULL,
      last_printed_by VARCHAR(120) NULL,
      last_payable DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      last_layout VARCHAR(30) NOT NULL DEFAULT 'Standard',
      created_by VARCHAR(120) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_family_voucher_family (family_code),
      KEY idx_family_voucher_no (voucher_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  /* align the table's collation with the school tables - family_code joins
     students.family_code, and a mixed collation breaks that "=" */
  await conn.query(
    "ALTER TABLE fee_family_vouchers CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
  );
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'fee_family_vouchers'",
  );
  console.log(rows[0].n ? "exists: fee_family_vouchers" : "MISSING: fee_family_vouchers");

  await conn.end();
  console.log("family vouchers applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
