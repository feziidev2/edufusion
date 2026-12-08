/**
 * Versioned Fee Structures (PRD: "Fee Structure").
 *
 *   "Campus/session/class*, applicable dates*, fee head lines*, amounts*,
 *    frequency*, due-day rule aur optional services define > version
 *    preview > approve/publish. Student admission par applicable version
 *    assign ho. Nayi rate future effective period par apply; past issued
 *    invoices unchanged. Individual override reason/approval ke saath."
 *
 * What this installs:
 *
 *   fee_structure_versions      one version per campus + session + class
 *   fee_structure_lines         the head lines a version carries
 *   fee_structure_assignments   which version a student bills under
 *   fee_structure_overrides     individual amount overrides, approved
 *   fee_plans.due_day           the due-day rule, carried onto billing
 *   fee_plans.version_id        a published version's install of plans
 *
 * Usage: node --env-file=.env.local scripts/apply-fee-structures.js
 */
const mysql = require("mysql2/promise");

async function hasColumn(conn, table, column) {
  const [rows] = await conn.query("SHOW COLUMNS FROM ?? LIKE ?", [table, column]);
  return rows.length > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  /* ---------------- fee_structure_versions ---------------- */
  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_structure_versions (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      campus VARCHAR(100) NOT NULL,
      session_name VARCHAR(32) NOT NULL,
      class_name VARCHAR(60) NOT NULL,
      version_no INT UNSIGNED NOT NULL DEFAULT 1,
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      default_due_day TINYINT UNSIGNED NOT NULL DEFAULT 5,
      status ENUM('Draft', 'Pending Approval', 'Published', 'Retired') NOT NULL DEFAULT 'Draft',
      notes VARCHAR(255) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_by VARCHAR(120) NULL,
      updated_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      approved_by VARCHAR(120) NULL,
      published_at DATETIME NULL,
      published_by VARCHAR(120) NULL,
      retired_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_fs_version (campus, session_name, class_name, version_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_structure_versions");
  if (!(await hasColumn(conn, "fee_structure_versions", "supersedes_id"))) {
    await conn.query(`
      ALTER TABLE fee_structure_versions
        ADD COLUMN supersedes_id INT UNSIGNED NULL,
        ADD UNIQUE KEY uq_fs_supersedes (supersedes_id),
        ADD CONSTRAINT fk_fs_supersedes FOREIGN KEY (supersedes_id) REFERENCES fee_structure_versions (id)
    `);
    console.log("added: fee_structure_versions.supersedes_id");
  }

  /* ---------------- fee_structure_lines ---------------- */
  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_structure_lines (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      version_id INT UNSIGNED NOT NULL,
      head_code VARCHAR(30) NOT NULL,
      head_name VARCHAR(120) NOT NULL,
      amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      frequency ENUM('Monthly', 'One-Time', 'Annual', 'Term') NOT NULL DEFAULT 'Monthly',
      due_day TINYINT UNSIGNED NULL,
      is_optional TINYINT(1) NOT NULL DEFAULT 0,
      sort_order INT UNSIGNED NOT NULL DEFAULT 0,
      CONSTRAINT fk_fsl_version FOREIGN KEY (version_id) REFERENCES fee_structure_versions (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_structure_lines");

  /* ---------------- fee_structure_assignments ---------------- */
  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_structure_assignments (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      admission_no VARCHAR(32) NOT NULL,
      campus VARCHAR(100) NOT NULL,
      session_name VARCHAR(32) NOT NULL,
      version_id INT UNSIGNED NOT NULL,
      assigned_by VARCHAR(120) NULL,
      assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_fsa_student (admission_no, session_name),
      CONSTRAINT fk_fsa_version FOREIGN KEY (version_id) REFERENCES fee_structure_versions (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_structure_assignments");

  /* ---------------- fee_structure_overrides ---------------- */
  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_structure_overrides (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      admission_no VARCHAR(32) NOT NULL,
      version_id INT UNSIGNED NULL,
      head_code VARCHAR(30) NOT NULL,
      head_name VARCHAR(120) NOT NULL,
      amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      reason VARCHAR(255) NOT NULL,
      status ENUM('Pending Approval', 'Approved', 'Rejected') NOT NULL DEFAULT 'Pending Approval',
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      requested_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      approved_by VARCHAR(120) NULL,
      decided_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_structure_overrides");

  /* ---------------- fee_plans carries the rule forward ---------------- */
  if (!(await hasColumn(conn, "fee_plans", "due_day"))) {
    await conn.query("ALTER TABLE fee_plans ADD COLUMN due_day TINYINT UNSIGNED NULL AFTER effective_to");
    console.log("added: fee_plans.due_day");
  }
  if (!(await hasColumn(conn, "fee_plans", "version_id"))) {
    await conn.query("ALTER TABLE fee_plans ADD COLUMN version_id INT UNSIGNED NULL AFTER due_day");
    console.log("added: fee_plans.version_id");
  }

  await conn.end();
  console.log("fee structure versioning applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
