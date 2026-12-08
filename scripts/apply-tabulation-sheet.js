/**
 * Test Management > Tabulation Sheet (For Particular Test) schema.
 *
 *   "Test/class choose > subject-wise maximum/obtained marks, total,
 *    percentage, grade aur special statuses preview > missing marks
 *    highlight > internal export/print. Draft sheet clearly Draft ho;
 *    official sheet approval ke baad."
 *
 * Tables:
 *   tabulation_sheets - one sheet per generation; the computed roster
 *                       rows are frozen into `data_snapshot` at
 *                       approval so the Official sheet stays stable.
 *                       Draft sheets always recompute live. Audit via
 *                       the test's `test_events` trail.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-tabulation-sheet.js
 */
const mysql = require("mysql2/promise");

async function tableExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
  });

  if (!(await tableExists(conn, "tabulation_sheets"))) {
    await conn.query(`
      CREATE TABLE tabulation_sheets (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sheet_no VARCHAR(24) NOT NULL,
        test_id BIGINT UNSIGNED NOT NULL,
        test_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        section_names VARCHAR(255) NOT NULL DEFAULT '',
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
        max_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        pass_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        row_count INT NOT NULL DEFAULT 0,
        entered_count INT NOT NULL DEFAULT 0,
        missing_count INT NOT NULL DEFAULT 0,
        status ENUM('Draft','Official') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        parent_sheet_id BIGINT UNSIGNED NULL,
        data_snapshot LONGTEXT NULL,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_tab_sheets_no (sheet_no),
        KEY idx_ts_test (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("tabulation_sheets created");
  }

  await conn.end();
  console.log("tabulation sheet applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
