/**
 * Test Management > Assign Grades (For Particular Test) schema.
 *
 *   "Test select > grading scale choose/create (grade, minimum/
 *    maximum percentage, label, pass/fail) > overlapping/gap ranges
 *    validate > sample marks preview > approve scale. Manual grade
 *    override restricted with reason; calculated percentage unchanged."
 *
 * Tables:
 *   grading_scales         - a named grading scale (versioned)
 *   grading_scale_bands    - grade bands: grade, min/max %, label, pass
 *   test_grade_scales      - one approved scale per test
 *   test_student_grades    - per-student computed grade + optional
 *                            manual override (percentage stays)
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-assign-grades-particular.js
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

  if (!(await tableExists(conn, "grading_scales"))) {
    await conn.query(`
      CREATE TABLE grading_scales (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        version VARCHAR(40) NOT NULL DEFAULT 'v1',
        description VARCHAR(255) NOT NULL DEFAULT '',
        is_active TINYINT NOT NULL DEFAULT 1,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_grading_scale_name_version (name, version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("grading_scales created");
  }

  if (!(await tableExists(conn, "grading_scale_bands"))) {
    await conn.query(`
      CREATE TABLE grading_scale_bands (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scale_id BIGINT UNSIGNED NOT NULL,
        grade VARCHAR(12) NOT NULL,
        min_pct DECIMAL(6,2) NOT NULL DEFAULT 0.00,
        max_pct DECIMAL(6,2) NOT NULL DEFAULT 100.00,
        label VARCHAR(60) NOT NULL DEFAULT '',
        is_pass TINYINT NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        KEY idx_gsb_scale (scale_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("grading_scale_bands created");
  }

  if (!(await tableExists(conn, "test_grade_scales"))) {
    await conn.query(`
      CREATE TABLE test_grade_scales (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        scale_id BIGINT UNSIGNED NOT NULL,
        approved TINYINT NOT NULL DEFAULT 0,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        assigned_by VARCHAR(120) NOT NULL DEFAULT '',
        assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_tgs_test (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_grade_scales created");
  }

  if (!(await tableExists(conn, "test_student_grades"))) {
    await conn.query(`
      CREATE TABLE test_student_grades (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        student_name VARCHAR(150) NOT NULL DEFAULT '',
        marks DECIMAL(8,2) NULL,
        max_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        percentage DECIMAL(6,2) NOT NULL DEFAULT 0.00,
        calculated_grade VARCHAR(12) NOT NULL DEFAULT '',
        final_grade VARCHAR(12) NOT NULL DEFAULT '',
        is_override TINYINT NOT NULL DEFAULT 0,
        override_reason VARCHAR(255) NOT NULL DEFAULT '',
        override_by VARCHAR(120) NOT NULL DEFAULT '',
        override_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_tsg_test_student (test_id, student_id),
        KEY idx_tsg_test (test_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_student_grades created");
  }

  await conn.end();
  console.log("assign grades (particular test) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
