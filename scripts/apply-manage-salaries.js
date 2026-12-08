/**
 * Salary & Loan Management > Manage Salaries schema.
 *
 * Adds the payment + payslip layer on top of the payroll runs that
 * Generate Salary creates. A run is never "paid" on generation - it
 * stays Approved/Partially Paid until a bank/cash payment is recorded
 * against it (date, account, reference), and a payslip is issued only
 * after that. Corrections to a posted run leave through a linked
 * adjustment run instead of editing the paid rows.
 *
 *   payroll_payments - one row per payment act (run, optional staff,
 *                     amount, date, account, method, reference)
 *   payslips        - one issued payslip per (run, staff)
 *
 * Usage: node scripts/apply-manage-salaries.js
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
    CREATE TABLE IF NOT EXISTS payroll_payments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT UNSIGNED NOT NULL,
      staff_id INT UNSIGNED NULL,
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      payment_date DATE NOT NULL,
      account_id BIGINT UNSIGNED NULL,
      account_name VARCHAR(120) NOT NULL DEFAULT '',
      method ENUM('Cash', 'Bank Transfer', 'Cheque', 'Mobile Wallet') NOT NULL DEFAULT 'Bank Transfer',
      reference VARCHAR(60) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_payroll_pay_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS payslips (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT UNSIGNED NOT NULL,
      staff_id INT UNSIGNED NOT NULL,
      payslip_no VARCHAR(24) NOT NULL DEFAULT '',
      issued_by VARCHAR(120) NOT NULL DEFAULT '',
      issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_payslip_run_staff (run_id, staff_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  /* upgrades for installs that already ran the older applier */
  const [runCols] = await conn.query("SHOW COLUMNS FROM payroll_runs");
  const runColNames = runCols.map((r) => r.Field);
  if (!runColNames.includes("adjustment_of")) {
    await conn.query("ALTER TABLE payroll_runs ADD COLUMN adjustment_of BIGINT UNSIGNED NULL AFTER department_name");
  }
  if (!runColNames.includes("payslip_issued")) {
    await conn.query("ALTER TABLE payroll_runs ADD COLUMN payslip_issued TINYINT(1) NOT NULL DEFAULT 0 AFTER approved_at");
  }
  await conn.query("ALTER TABLE payroll_runs MODIFY COLUMN status ENUM('Draft','HR Review','Approved','Posted','Partially Paid','Paid') NOT NULL DEFAULT 'Draft'");
  await conn.query("ALTER TABLE payroll_lines MODIFY COLUMN status ENUM('Draft','HR Review','Approved','Posted','Partially Paid','Paid') NOT NULL DEFAULT 'Draft'");

  const [tables] = await conn.query("SHOW TABLES");
  const names = tables.map((t) => Object.values(t)[0]).filter((n) => /payroll|payslip/i.test(n));
  names.forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("manage salaries applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
