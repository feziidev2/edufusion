/**
 * Direct Payment - Custom Payment (PRD: accounting > direct payment > custom payment).
 *
 *   "Payer name*, purpose/fee head*, amount*, date*, payment account*,
 *    method* aur reference enter; student/family link optional.
 *    Preview accounting category > post > receipt. Agar existing
 *    invoice settle ho raha ho to usi invoice par allocate karein;
 *    custom income bana kar dues outstanding na chhorein. Nonstudent
 *    income separate reportable ho."
 *
 * What this installs:
 *
 *   fee_custom_payments   the counter's custom receipt: a payer who is
 *                         not necessarily a student, the fee head the
 *                         money is for, how much came in and through
 *                         which account, the optional student / family
 *                         link, the invoice it settled (if any), and the
 *                         reversal / refund rounds on top.
 *
 * The invoice settlement rows keep living in fee_payments (reference =
 * the payment number), so a settled invoice stays derived from
 * SUM(Posted) like any other collection. Money that is not settling an
 * invoice goes to the fee head's own account - "Fee Income" or the
 * liability head says "Security Deposits Held" - and the receipt row
 * remembers that its payer was not a student, which is what makes the
 * non-student income separately reportable.
 *
 * Usage: node scripts/apply-custom-payment.js   (safe to re-run)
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
    CREATE TABLE IF NOT EXISTS fee_custom_payments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      payment_no VARCHAR(32) NOT NULL,
      payer_name VARCHAR(160) NOT NULL,
      payer_contact VARCHAR(60) NULL,
      purpose VARCHAR(120) NOT NULL,
      purpose_code VARCHAR(30) NULL,
      purpose_category VARCHAR(40) NULL,
      purpose_account VARCHAR(60) NOT NULL,
      account_type ENUM('Revenue', 'Liability') NOT NULL DEFAULT 'Revenue',
      amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      student_no VARCHAR(32) NULL,
      student_name VARCHAR(160) NULL,
      class_name VARCHAR(60) NULL,
      family_code VARCHAR(32) NULL,
      campus VARCHAR(100) NULL,
      invoice_id BIGINT UNSIGNED NULL,
      invoice_no VARCHAR(32) NULL,
      method VARCHAR(40) NOT NULL,
      payment_account VARCHAR(80) NULL,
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
      UNIQUE KEY uq_custom_payment_no (payment_no),
      KEY idx_cp_student (student_no),
      KEY idx_cp_purpose (purpose_code),
      KEY idx_cp_received (received_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_custom_payments");

  await conn.end();
  console.log("custom payment applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
