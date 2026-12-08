/**
 * Test Management > Teacher Remarks (For Particular Test) schema.
 *
 *   "Test/student select > subject/class remarks, strengths aur
 *    improvement notes enter > Save Draft > reviewer approve.
 *    Parent-visible remarks publication ke baad show. Multiple
 *    teachers ke remarks subject-wise retain hon."
 *
 * Table:
 *   test_remarks - one row PER TEACHER per (test, student), so every
 *                  teacher's subject-wise remarks are retained; the
 *                  reviewer approves each remark and it becomes
 *                  parent-visible once the test is Published.
 *                  Audit narration reused from `test_events`.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-teacher-remarks.js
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

  if (!(await tableExists(conn, "test_remarks"))) {
    await conn.query(`
      CREATE TABLE test_remarks (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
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
        UNIQUE KEY uq_test_remarks (test_id, student_id, entered_by_id),
        KEY idx_test_remarks_student (student_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_remarks created");
  }

  await conn.end();
  console.log("teacher remarks applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
