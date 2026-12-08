/**
 * Installs the audit tables required by /api/admissions/bulk.
 * Safe to re-run: existing tables are preserved.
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
  await conn.query(`CREATE TABLE IF NOT EXISTS admission_imports (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    import_reference VARCHAR(40) NOT NULL UNIQUE,
    campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus', default_class VARCHAR(60) NULL,
    status ENUM('Dry Run', 'Completed', 'Completed With Errors', 'Blocked') NOT NULL DEFAULT 'Dry Run',
    import_mode ENUM('Valid Only', 'All Or Nothing') NULL,
    total_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0, valid_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    warning_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0, error_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    imported_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await conn.query(`CREATE TABLE IF NOT EXISTS admission_import_rows (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, import_id INT UNSIGNED NOT NULL,
    row_no SMALLINT UNSIGNED NOT NULL, external_reference VARCHAR(64) NULL, first_name VARCHAR(80) NULL,
    last_name VARCHAR(80) NULL, dob DATE NULL, gender ENUM('Male', 'Female', 'Other') NULL,
    class_name VARCHAR(60) NULL, section_name VARCHAR(32) NULL, admission_date DATE NULL,
    guardian_name VARCHAR(160) NULL, guardian_relation VARCHAR(40) NULL, guardian_mobile VARCHAR(30) NULL,
    address VARCHAR(255) NULL, family_reference VARCHAR(64) NULL, fee_structure_code VARCHAR(64) NULL,
    row_status ENUM('Valid', 'Warning', 'Error') NOT NULL DEFAULT 'Error', issues JSON NULL,
    admission_no VARCHAR(32) NULL, student_id BIGINT UNSIGNED NULL, application_no VARCHAR(32) NULL,
    processed_at DATETIME NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_admission_import_rows (import_id, row_no), KEY idx_admission_import_rows_import (import_id),
    CONSTRAINT fk_admission_import_rows_import FOREIGN KEY (import_id) REFERENCES admission_imports (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await conn.end();
  console.log("Bulk admission tables are ready.");
})().catch((error) => { console.error(error); process.exit(1); });
