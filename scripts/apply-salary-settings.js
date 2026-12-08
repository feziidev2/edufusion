/**
 * Salary & Loan Management > Salary Settings schema.
 *
 *   salary_settings_versions - versioned configuration: payroll period,
 *                             pay date, earning/deduction components,
 *                             working-day denominator, leave/late rules,
 *                             rounding, bank export layout, approvals and
 *                             payslip template. Only one version is
 *                             ACTIVE at a time; statutory/tax deductions
 *                             come from the approved configuration, never
 *                             hard-coded.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-salary-settings.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
    dateStrings: true,
    multipleStatements: true,
  });

  await conn.query(`
    CREATE TABLE IF NOT EXISTS salary_settings_versions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      version_no VARCHAR(24) NOT NULL DEFAULT '',
      payroll_period VARCHAR(20) NOT NULL DEFAULT 'Monthly',
      pay_date_rule VARCHAR(60) NOT NULL DEFAULT 'Last working day',
      working_days_denominator INT UNSIGNED NOT NULL DEFAULT 30,
      leave_rule VARCHAR(120) NOT NULL DEFAULT 'Unpaid leave deducts 1 day per absent',
      late_rule VARCHAR(120) NOT NULL DEFAULT 'Late beyond threshold deducts half day',
      late_threshold_minutes INT UNSIGNED NOT NULL DEFAULT 15,
      rounding_rule VARCHAR(40) NOT NULL DEFAULT '2 decimals',
      bank_export_layout VARCHAR(60) NOT NULL DEFAULT 'Standard CSV',
      approval_rule VARCHAR(120) NOT NULL DEFAULT 'HR review then finance approve',
      payslip_template VARCHAR(60) NOT NULL DEFAULT 'Standard payslip',
      earning_components TEXT NOT NULL,
      deduction_components TEXT NOT NULL,
      tax_mode VARCHAR(40) NOT NULL DEFAULT 'School approved slabs',
      is_active TINYINT(1) NOT NULL DEFAULT 0,
      activated_by VARCHAR(120) NULL,
      activated_at DATETIME NULL,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      deleted_by VARCHAR(120) NULL,
      delete_reason VARCHAR(255) NULL,
      UNIQUE KEY uq_salary_settings_version (version_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  const [deleteColumns] = await conn.query("SHOW COLUMNS FROM salary_settings_versions LIKE 'deleted_at'");
  if (!deleteColumns.length) {
    await conn.query(`
      ALTER TABLE salary_settings_versions
        ADD COLUMN deleted_at DATETIME NULL,
        ADD COLUMN deleted_by VARCHAR(120) NULL,
        ADD COLUMN delete_reason VARCHAR(255) NULL
    `);
  }

  /* seed one default active version if none exists */
  const [existing] = await conn.query("SELECT COUNT(*) n FROM salary_settings_versions");
  if (Number(existing[0].n) === 0) {
    await conn.query(
      `INSERT INTO salary_settings_versions
         (version_no, payroll_period, pay_date_rule, working_days_denominator, leave_rule, late_rule,
          late_threshold_minutes, rounding_rule, bank_export_layout, approval_rule, payslip_template,
          earning_components, deduction_components, tax_mode, is_active, created_by)
       VALUES
         ('SS-2026-0001', 'Monthly', 'Last working day', 30,
          'Unpaid leave deducts 1 day per absent', 'Late beyond threshold deducts half day', 15,
          '2 decimals', 'Standard CSV', 'HR review then finance approve', 'Standard payslip',
          '[{"name":"Basic Salary","code":"BASIC","type":"Earning"},{"name":"House Rent Allowance","code":"HRA","type":"Earning"},{"name":"Medical Allowance","code":"MED","type":"Earning"}]',
          '[{"name":"Provident Fund","code":"PF","type":"Deduction","rate":"school approved"},{"name":"Income Tax","code":"TAX","type":"Deduction","rate":"school approved slabs"}]',
          'School approved slabs', 1, 'seed')`,
    );
  }

  const [t] = await conn.query("SHOW TABLES");
  const names = t.map((r) => Object.values(r)[0]).filter((n) => /salary_settings/i.test(n));
  names.forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("salary settings applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
