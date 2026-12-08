/**
 * Salary & Loan Management > Loan Management schema.
 *
 *   loan_requests   - the request > approval > disbursement lifecycle,
 *                     plus the running principal/repaid/remaining
 *   loan_repayments - installment / skip / extra / prepayment rows,
 *                     each one approved before it posts
 *   loan_settlements - employee-exit settlement preview + record
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-loan-management.js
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
    CREATE TABLE IF NOT EXISTS loan_requests (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      staff_id INT UNSIGNED NOT NULL,
      employee_id VARCHAR(20) NOT NULL DEFAULT '',
      employee_name VARCHAR(160) NOT NULL DEFAULT '',
      department VARCHAR(120) NOT NULL DEFAULT '',
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      purpose VARCHAR(255) NOT NULL DEFAULT '',
      issue_date DATE NOT NULL,
      repayment_start VARCHAR(7) NOT NULL DEFAULT '',
      installment_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      installment_count INT UNSIGNED NOT NULL DEFAULT 0,
      terms VARCHAR(500) NOT NULL DEFAULT '',
      attachment_name VARCHAR(160) NOT NULL DEFAULT '',
      attachment_url VARCHAR(255) NOT NULL DEFAULT '',
      status ENUM('Requested','Approved','Disbursed','Active','Closed','Rejected','Settled') NOT NULL DEFAULT 'Requested',
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      rejection_reason VARCHAR(255) NULL,
      disbursed_by VARCHAR(120) NULL,
      disbursed_at DATETIME NULL,
      disbursement_reference VARCHAR(60) NOT NULL DEFAULT '',
      principal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      disbursed_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      repaid_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      remaining_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_loan_staff (staff_id),
      KEY idx_loan_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS loan_repayments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      loan_id BIGINT UNSIGNED NOT NULL,
      staff_id INT UNSIGNED NOT NULL,
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      repayment_date DATE NOT NULL,
      repayment_type ENUM('Installment','Skip','Extra','Prepayment') NOT NULL DEFAULT 'Installment',
      status ENUM('Pending','Approved','Posted') NOT NULL DEFAULT 'Pending',
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      note VARCHAR(255) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_loanrep_loan (loan_id),
      KEY idx_loanrep_staff (staff_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS loan_settlements (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      staff_id INT UNSIGNED NOT NULL,
      loan_id BIGINT UNSIGNED NULL,
      exit_date DATE NOT NULL,
      outstanding DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      settlement_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      note VARCHAR(255) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  const [t] = await conn.query("SHOW TABLES");
  const names = t.map((r) => Object.values(r)[0]).filter((n) => /loan/i.test(n));
  names.forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("loan management applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
