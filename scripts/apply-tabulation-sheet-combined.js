/**
 * Test Management > Tabulation Sheet (For Combined Result) schema.
 *
 *   "Final scheme/class > included exam totals/weights and final grade >
 *    exceptions inspect > principal approval > publish. Approved result
 *    snapshot preserve, future grading setting past sheet na badle."
 *
 * Tables:
 *   combined_result_tabulation_sheets - one sheet per generation; the computed
 *                                       roster rows are frozen into `data_snapshot`
 *                                       at approval so the Official sheet stays stable.
 *                                       Draft sheets always recompute live. Audit via
 *                                       the scheme's events trail.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-tabulation-sheet-combined.js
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

  if (!(await tableExists(conn, "combined_result_tabulation_sheets"))) {
    await conn.query(`
      CREATE TABLE combined_result_tabulation_sheets (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sheet_no VARCHAR(24) NOT NULL,
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_no VARCHAR(24) NOT NULL,
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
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
        UNIQUE KEY uq_crts_sheet_no (sheet_no),
        KEY idx_crts_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_result_tabulation_sheets created");
  }

  await conn.end();
  console.log("tabulation sheet (combined result) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});