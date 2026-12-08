/**
 * Test Management > Test List schema.
 *
 *   "Common assessment rules: har test ka campus/session/class/subject
 *    scope, maximum/pass marks, date, grading scale version aur
 *    publication status ho. Blank marks = Not Entered; zero = actual
 *    zero; Absent, Exempt aur Withheld alag statuses. Marks maximum se
 *    zyada ya negative na hon. Combined result ke weights ka total
 *    100% ho; missing tests ka treatment explicit ho. Formula:
 *    weighted percentage = sum of each included test percentage
 *    multiplied by its weight. Grading aur rounding policy calculation
 *    se pehle select ho."
 *
 *   "Test List: Teacher/Admin Add Test > name*, session*, term*,
 *    class/sections*, subjects*, max/pass marks*, assessment date aur
 *    weight enter > Save Draft > schedule/publish internally. Status
 *    Draft, Scheduled, Marks Open, Under Review, Approved, Published,
 *    Locked. Used test archive; completed test delete na ho."
 *
 * Tables:
 *   tests            - one row per test (status flow + scope + marks)
 *   test_events      - audit trail of status transitions
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-test-list.js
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

  if (!(await tableExists(conn, "tests"))) {
    await conn.query(`
      CREATE TABLE tests (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_no VARCHAR(24) NOT NULL,
        name VARCHAR(150) NOT NULL,
        academic_year_id BIGINT UNSIGNED NULL,
        academic_year_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        class_id BIGINT UNSIGNED NULL,
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        section_ids VARCHAR(120) NOT NULL DEFAULT '',
        section_names VARCHAR(255) NOT NULL DEFAULT '',
        subject_id BIGINT UNSIGNED NULL,
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
        max_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        pass_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        assessment_date DATE NOT NULL,
        weight DECIMAL(6,2) NOT NULL DEFAULT 0.00,
        grading_scale VARCHAR(80) NOT NULL DEFAULT '',
        status ENUM('Draft','Scheduled','Marks Open','Under Review','Approved','Published','Locked') NOT NULL DEFAULT 'Draft',
        is_archived TINYINT NOT NULL DEFAULT 0,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        scheduled_at DATETIME NULL,
        published_at DATETIME NULL,
        locked_at DATETIME NULL,
        UNIQUE KEY uq_test_no (test_no),
        KEY idx_test_status (status),
        KEY idx_test_class (class_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("tests created");
  }

  if (!(await tableExists(conn, "test_events"))) {
    await conn.query(`
      CREATE TABLE test_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(40) NOT NULL DEFAULT '',
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_test_event_test (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_events created");
  }

  await conn.end();
  console.log("test list applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
