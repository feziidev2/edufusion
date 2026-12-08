/**
 * Salary & Loan Management > Generate Salary Increment (By Percentage) schema.
 *
 *   salary_structure_versions - versioned salary rows per staff: effective
 *                              date, base, allowances, increment type
 *                              (Percentage), value, applied on (Base or
 *                              Total), reason, approval
 *   salary_arrears           - authorized arrears created when an
 *                              approved increment is back-dated: the
 *                              monthly delta is payable in the next
 *                              payroll line (past paid payroll stays
 *                              untouched)
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-salary-increment.js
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
    CREATE TABLE IF NOT EXISTS salary_structure_versions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      staff_id INT UNSIGNED NOT NULL,
      employee_id VARCHAR(20) NOT NULL DEFAULT '',
      employee_name VARCHAR(160) NOT NULL DEFAULT '',
      effective_date DATE NOT NULL,
      base_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      allowances DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      increment_type ENUM('Percentage', 'Amount', 'Decrement-Percentage', 'Decrement-Amount') NOT NULL DEFAULT 'Percentage',
      increment_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      applied_on ENUM('Base', 'Total') NOT NULL DEFAULT 'Base',
      reason VARCHAR(255) NOT NULL DEFAULT '',
      status ENUM('Draft', 'Approved') NOT NULL DEFAULT 'Draft',
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_ssv_staff (staff_id, effective_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS salary_arrears (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      staff_id INT UNSIGNED NOT NULL,
      version_id BIGINT UNSIGNED NOT NULL,
      monthly_delta DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      months INT UNSIGNED NOT NULL DEFAULT 0,
      total_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      remaining_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      status ENUM('Pending', 'Paid') NOT NULL DEFAULT 'Pending',
      paid_run_id BIGINT UNSIGNED NULL,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  /* add arrears column to payroll_lines if missing */
  const [plCols] = await conn.query("SHOW COLUMNS FROM payroll_lines");
  const plNames = plCols.map((r) => r.Field);
  if (!plNames.includes("arrears")) {
    await conn.query("ALTER TABLE payroll_lines ADD COLUMN arrears DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER manual_adjustment");
  }

  const [t] = await conn.query("SHOW TABLES");
  const names = t.map((r) => Object.values(r)[0]).filter((n) => /version|arrear/i.test(n));
  names.forEach((n) => console.log("exists:", n));
  await conn.query(`
    CREATE TABLE IF NOT EXISTS salary_policies (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL DEFAULT 'Default',
      min_increment_amount DECIMAL(12,2) NULL,
      max_increment_amount DECIMAL(12,2) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    INSERT INTO salary_policies (name, min_increment_amount, max_increment_amount, is_active)
    SELECT 'Default', 0.00, 100000.00, 1 FROM DUAL
    WHERE NOT EXISTS (SELECT 1 FROM salary_policies)
  `);
  await conn.end();
  console.log("salary increment applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
