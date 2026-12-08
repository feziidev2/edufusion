/**
 * Test Management > Marks Entry schema.
 *
 *   "Test/class/subject select > assigned teacher roster load >
 *    obtained marks ya special status enter/import > validate totals >
 *    Save Draft > Submit for Review. Reviewer return corrections ya
 *    approve kare. Marks lock approval/publication ke baad; changes
 *    reason aur republish audit se."
 *
 * Tables:
 *   test_marks        - one row per (test, student); obtained is NULL
 *                       until entered, absent/exempt/withheld are
 *                       separate entry statuses (blank = Not Entered).
 *   marks_submissions - review state per test (Draft -> Submitted ->
 *                       Approved / Returned). Audit narration reused
 *                       from the existing `test_events` trail.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-marks-entry.js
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

  if (!(await tableExists(conn, "test_marks"))) {
    await conn.query(`
      CREATE TABLE test_marks (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        obtained DECIMAL(8,2) NULL,
        entry_status ENUM('Entered','Absent','Exempt','Withheld') NULL,
        entered_by VARCHAR(120) NOT NULL DEFAULT '',
        entered_by_id BIGINT UNSIGNED NULL,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_test_marks (test_id, student_id),
        KEY idx_test_marks_student (student_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_marks created");
  }

  if (!(await tableExists(conn, "marks_submissions"))) {
    await conn.query(`
      CREATE TABLE marks_submissions (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        status ENUM('Draft','Submitted','Returned','Approved') NOT NULL DEFAULT 'Draft',
        submitted_by VARCHAR(120) NOT NULL DEFAULT '',
        submitted_by_id BIGINT UNSIGNED NULL,
        submitted_at DATETIME NULL,
        reviewed_by VARCHAR(120) NOT NULL DEFAULT '',
        reviewed_at DATETIME NULL,
        review_note VARCHAR(255) NOT NULL DEFAULT '',
        UNIQUE KEY uq_marks_submissions (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("marks_submissions created");
  }

  await conn.end();
  console.log("marks entry applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
