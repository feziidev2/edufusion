/**
 * Direct Payment - Student Payment (PRD: accounting > direct payment > student payment).
 *
 *   "Student/admission number search > open invoices/arrears load >
 *    allocation order preview > received amount*, date*,
 *    cash/bank/gateway method*, receiving account*, reference* for
 *    noncash enter > Confirm Collection. Underpayment allowed policy
 *    ke mutabiq; overpayment explicitly advance banaye. Unique receipt
 *    number > print/send > cashier collection report update.
 *    Refund/reversal separate permission aur reason ke saath."
 *
 * What this installs:
 *
 *   fee_direct_payments   the cashier's receipt header: one collection,
 *                         one number, the whole frame - how much came
 *                         in, what it settled, what overflowed into an
 *                         advance, and the reversal / refund rounds.
 *
 * The per-invoice settlement rows keep living in fee_payments (the
 * shared ledger, reference = the payment number), so every invoice
 * stays derived from SUM(Posted) and the dues side of the house reads
 * this collection like any other. Refund / reversal turn those rows
 * to 'Refunded' / 'Reversed' - the invoice recalculation drops them on
 * its own, nothing is edited by hand.
 *
 * Usage: node scripts/apply-direct-payment.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_direct_payments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      payment_no VARCHAR(32) NOT NULL,
      admission_no VARCHAR(32) NOT NULL,
      student_name VARCHAR(160) NOT NULL,
      class_name VARCHAR(60) NULL,
      family_code VARCHAR(32) NULL,
      campus VARCHAR(100) NULL,
      amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      applied_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      advance_id BIGINT UNSIGNED NULL,
      method VARCHAR(40) NOT NULL,
      receiving_account VARCHAR(80) NULL,
      reference VARCHAR(80) NULL,
      breakdown VARCHAR(500) NULL,
      status ENUM('Posted', 'Reversed', 'Refunded') NOT NULL DEFAULT 'Posted',
      note VARCHAR(255) NULL,
      reverse_reason VARCHAR(255) NULL,
      reversed_by VARCHAR(120) NULL,
      reversed_at DATETIME NULL,
      received_at DATETIME NOT NULL,
      received_by VARCHAR(120) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_direct_payment_no (payment_no),
      KEY idx_dp_student (admission_no),
      KEY idx_dp_received (received_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_direct_payments");

  await conn.end();
  console.log("direct payment applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
