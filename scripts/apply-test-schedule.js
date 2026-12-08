/**
 * Test Management > Test Schedule schema.
 *
 *   "Test/class/subject > date, start/end time, room aur invigilator
 *    enter > timetable/teacher clashes validate > publish schedule >
 *    students notify. Reschedule reason aur revised version record ho."
 *
 * Tables:
 *   test_schedules - one scheduled sitting per test; reschedule keeps
 *                    the old row ('Rescheduled') and adds a revised
 *                    version row with the recorded reason (audit via
 *                    the test's `test_events` trail).
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-test-schedule.js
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

  if (!(await tableExists(conn, "test_schedules"))) {
    await conn.query(`
      CREATE TABLE test_schedules (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        schedule_no VARCHAR(24) NOT NULL,
        test_id BIGINT UNSIGNED NOT NULL,
        test_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        section_names VARCHAR(255) NOT NULL DEFAULT '',
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
        schedule_date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        room VARCHAR(60) NOT NULL DEFAULT '',
        invigilator VARCHAR(160) NOT NULL DEFAULT '',
        invigilator_id BIGINT UNSIGNED NULL,
        status ENUM('Draft','Published','Rescheduled','Cancelled') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        parent_schedule_id BIGINT UNSIGNED NULL,
        reschedule_reason VARCHAR(255) NOT NULL DEFAULT '',
        published_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_test_schedules_no (schedule_no),
        KEY idx_ts_date (schedule_date),
        KEY idx_ts_test (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_schedules created");
  }

  await conn.end();
  console.log("test schedule applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
