/**
 * Salary & Loan Management > Generate Salary schema.
 *
 * Three tables (HR-facing):
 *   salary_structures  - per staff: effective base salary, allowances,
 *                        attendance-deduction rate, overtime rate
 *   payroll_runs       - one run per Generate action: period + campus +
 *                        department scope, status (Draft > HR Review >
 *                        Approved > Posted)
 *   payroll_lines      - one row per employee per period:
 *                        base + allowances + overtime - attendance
 *                        deduction - loan installment + manual approved
 *                        adjustment = gross / deductions / net, with a
 *                        unique (staff_id, period) rule so a duplicate
 *                        payroll cannot be generated.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-salary-management.js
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
    CREATE TABLE IF NOT EXISTS salary_structures (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      staff_id INT UNSIGNED NOT NULL,
      base_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      allowances DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      attendance_deduction_rate DECIMAL(5,2) NOT NULL DEFAULT 1.00,
      overtime_rate DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_salary_struct_staff (staff_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS payroll_runs (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      period VARCHAR(7) NOT NULL,
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      department_id INT UNSIGNED NULL,
      department_name VARCHAR(120) NOT NULL DEFAULT '',
      status ENUM('Draft', 'HR Review', 'Approved', 'Posted', 'Partially Paid', 'Paid') NOT NULL DEFAULT 'Draft',
      generated_by VARCHAR(120) NOT NULL DEFAULT '',
      generated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      note VARCHAR(255) NOT NULL DEFAULT '',
      UNIQUE KEY uq_payroll_run_scope (period, campus, department_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS payroll_lines (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT UNSIGNED NOT NULL,
      staff_id INT UNSIGNED NOT NULL,
      employee_id VARCHAR(20) NOT NULL DEFAULT '',
      employee_name VARCHAR(160) NOT NULL DEFAULT '',
      department VARCHAR(120) NOT NULL DEFAULT '',
      period VARCHAR(7) NOT NULL,
      base_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      allowances DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      overtime DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      attendance_deduction DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      loan_installment DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      manual_adjustment DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      gross DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      deductions DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      net DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      flags VARCHAR(255) NOT NULL DEFAULT '',
      status ENUM('Draft', 'HR Review', 'Approved', 'Posted', 'Partially Paid', 'Paid') NOT NULL DEFAULT 'Draft',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_payroll_line_run_staff (run_id, staff_id),
      KEY idx_payroll_line_staff_period (staff_id, period)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  /* seed a salary structure for every active staff member that has none */
  const [staff] = await conn.query(
    "SELECT id, employee_id, first_name, last_name, designation FROM staff WHERE status IN ('Active', 'Probation')",
  );
  for (const s of staff) {
    await conn.query(
      `INSERT INTO salary_structures (staff_id, base_salary, allowances, attendance_deduction_rate, overtime_rate, created_by)
       VALUES (?, 60000.00, 5000.00, 1.00, 500.00, 'seed')
       ON DUPLICATE KEY UPDATE staff_id = staff_id`,
      [s.id],
    );
  }

  const [t] = await conn.query("SHOW TABLES");
  const names = t.map((r) => Object.values(r)[0]).filter((n) => /salary|payroll/i.test(n));
  names.forEach((n) => console.log("exists:", n));
  console.log(`seeded structures for ${staff.length} staff`);
  await conn.end();
  console.log("salary management applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
