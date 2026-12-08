/**
 * Manage Student Behavior > Progress Tracking schema.
 *
 *   "Student/time range > behavior timeline > goal, assigned mentor,
 *    action plan, review date aur progress note add > follow-up >
 *    close/reopen. Improvement ko incident count ke saath context mein
 *    show karein; disputed record correction history rakhe."
 *
 * Tables:
 *   behavior_progress_plans      - one goal/action plan per student
 *                                 (mentor, review date, status)
 *   behavior_progress_events     - audit trail: follow-up notes,
 *                                 close, reopen
 *   behavior_progress_corrections- disputed-record correction history
 *                                 (field, old/new, reason, actor)
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-behavior-progress-tracking.js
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

  if (!(await tableExists(conn, "behavior_progress_plans"))) {
    await conn.query(`
      CREATE TABLE behavior_progress_plans (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        plan_no VARCHAR(24) NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        student_name VARCHAR(150) NOT NULL DEFAULT '',
        grade VARCHAR(40) NOT NULL DEFAULT '',
        section VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        goal VARCHAR(255) NOT NULL DEFAULT '',
        mentor_id BIGINT UNSIGNED NULL,
        mentor_name VARCHAR(120) NOT NULL DEFAULT '',
        action_plan TEXT NOT NULL,
        review_date DATE NULL,
        progress_note TEXT NOT NULL,
        points_delta INT NOT NULL DEFAULT 0,
        status ENUM('Active','Closed','Reopened','Completed') NOT NULL DEFAULT 'Active',
        reopen_count INT NOT NULL DEFAULT 0,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        closed_at DATETIME NULL,
        closed_by VARCHAR(120) NOT NULL DEFAULT '',
        UNIQUE KEY uq_behavior_plan_no (plan_no),
        KEY idx_behavior_plan_student (student_id),
        KEY idx_behavior_plan_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("behavior_progress_plans created");
  }

  if (!(await tableExists(conn, "behavior_progress_events"))) {
    await conn.query(`
      CREATE TABLE behavior_progress_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        plan_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(40) NOT NULL DEFAULT '',
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_behavior_plan_event_plan (plan_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("behavior_progress_events created");
  }

  if (!(await tableExists(conn, "behavior_progress_corrections"))) {
    await conn.query(`
      CREATE TABLE behavior_progress_corrections (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        plan_id BIGINT UNSIGNED NOT NULL,
        field VARCHAR(40) NOT NULL DEFAULT '',
        old_value TEXT NOT NULL,
        new_value TEXT NOT NULL,
        reason VARCHAR(255) NOT NULL DEFAULT '',
        actor VARCHAR(120) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_behavior_plan_corr_plan (plan_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("behavior_progress_corrections created");
  }

  await conn.end();
  console.log("behavior progress tracking applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
