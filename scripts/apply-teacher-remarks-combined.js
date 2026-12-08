/**
 * Test Management > Teacher Remarks (For Combined Result) schema.
 *
 *   "Combined scheme/student select > consolidated performance
 *    inspect > final remark enter > approve > combined marksheet se
 *    link. Individual test remarks overwrite na hon."
 *
 * Tables:
 *   combined_result_remarks - final remark per teacher per (scheme,
 *                             student): separate table so the
 *                             per-test remarks in `test_remarks` are
 *                             never touched/overwritten.
 *   combined_remark_events  - audit trail (no `tests` row to reuse
 *                             events from here).
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-teacher-remarks-combined.js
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

  if (!(await tableExists(conn, "combined_result_remarks"))) {
    await conn.query(`
      CREATE TABLE combined_result_remarks (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        class_remarks VARCHAR(500) NOT NULL DEFAULT '',
        strengths VARCHAR(500) NOT NULL DEFAULT '',
        improvements VARCHAR(500) NOT NULL DEFAULT '',
        status ENUM('Draft','Submitted','Approved') NOT NULL DEFAULT 'Draft',
        entered_by VARCHAR(120) NOT NULL DEFAULT '',
        entered_by_id BIGINT UNSIGNED NULL,
        reviewed_by VARCHAR(120) NOT NULL DEFAULT '',
        reviewed_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_crr (scheme_id, student_id, entered_by_id),
        KEY idx_crr_student (student_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_result_remarks created");
  }

  if (!(await tableExists(conn, "combined_remark_events"))) {
    await conn.query(`
      CREATE TABLE combined_remark_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(60) NOT NULL,
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_cre_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_remark_events created");
  }

  await conn.end();
  console.log("teacher remarks (combined) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
