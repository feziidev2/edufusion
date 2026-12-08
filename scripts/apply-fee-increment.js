/**
 * Generate Fee Increment By Percentage (PRD: accounting > generate fee
 * increment > increment by percentage).
 *
 *   "Campus/class/fee heads*, base version*, percentage*, rounding*,
 *    effective date* enter > old/new per-student rate preview > excluded
 *    students/discount treatment check > approval > publish new fee-plan
 *    version. Misal PKR 5,000 par 10% increment se PKR 5,500 base rate.
 *    Issued invoices change na hon."
 *
 * What this installs:
 *
 *   fee_increment_batches     one increment decision: campus, session,
 *                             percentage, rounding mode, effective date,
 *                             and its own Draft -> Pending Approval ->
 *                             Published approval trail.
 *   fee_increment_items       one row per class + fee head: the base
 *                             version it read, old -> new amounts, and how
 *                             many students the lift touches.
 *   fee_increment_exclusions  students carved out of the lift, with a
 *                             reason; at publish they lock their old rate
 *                             through the approved override mechanism.
 *
 * Nothing here touches fee_invoices - a published increment only affects
 * FUTURE billing (a new fee-plans install from the effective date), while
 * issued invoices carry their own charges and stay exactly as issued.
 *
 * Usage: node scripts/apply-fee-increment.js   (safe to re-run)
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
    CREATE TABLE IF NOT EXISTS fee_increment_batches (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      campus VARCHAR(100) NOT NULL,
      session_name VARCHAR(32) NOT NULL,
      percentage DECIMAL(6, 2) NOT NULL,
      rounding ENUM('Exact', 'Nearest 10', 'Nearest 100', 'Round Up 10', 'Round Up 100') NOT NULL DEFAULT 'Exact',
      effective_from DATE NOT NULL,
      status ENUM('Draft', 'Pending Approval', 'Published', 'Discarded') NOT NULL DEFAULT 'Draft',
      affected_students INT UNSIGNED NOT NULL DEFAULT 0,
      excluded_students INT UNSIGNED NOT NULL DEFAULT 0,
      published_version_nos VARCHAR(255) NULL,
      notes VARCHAR(255) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      approved_by VARCHAR(120) NULL,
      published_at DATETIME NULL,
      published_by VARCHAR(120) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_fib_status (status),
      KEY idx_fib_campus (campus)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_increment_batches");

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_increment_items (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_id INT UNSIGNED NOT NULL,
      class_name VARCHAR(60) NOT NULL,
      fee_head VARCHAR(120) NOT NULL,
      head_code VARCHAR(30) NULL,
      base_version_id INT UNSIGNED NULL,
      base_version_no INT UNSIGNED NULL,
      old_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      new_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      frequency ENUM('Monthly', 'One-Time', 'Annual', 'Term') NOT NULL DEFAULT 'Monthly',
      due_day TINYINT UNSIGNED NULL,
      affected_students INT UNSIGNED NOT NULL DEFAULT 0,
      CONSTRAINT fk_fii_batch FOREIGN KEY (batch_id) REFERENCES fee_increment_batches (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_increment_items");

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_increment_exclusions (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_id INT UNSIGNED NOT NULL,
      admission_no VARCHAR(32) NOT NULL,
      student_name VARCHAR(160) NOT NULL,
      class_name VARCHAR(60) NOT NULL,
      reason VARCHAR(255) NOT NULL,
      CONSTRAINT fk_fie_batch FOREIGN KEY (batch_id) REFERENCES fee_increment_batches (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_increment_exclusions");

  await conn.end();
  console.log("fee increment applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
