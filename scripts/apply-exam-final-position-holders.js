/**
 * Exam Management > Position Holders (For Final Result) schema.
 *
 * Stores versioned rankings calculated from final weighted percentages and
 * the accompanying immutable audit events. Each row preserves its selected
 * rank scope (class-wide or section-wise) and ranking policy.
 *
 * Idempotent: safe to run more than once.
 * Usage: node scripts/apply-exam-final-position-holders.js
 */
const mysql = require("mysql2/promise");

async function tableExists(connection, name) {
  const [rows] = await connection.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

async function columnExists(connection, table, column) {
  const [rows] = await connection.query(
    "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, column],
  );
  return Number(rows[0].n) > 0;
}

(async () => {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
    dateStrings: true,
  });

  if (!(await tableExists(connection, "exam_final_position_holders"))) {
    await connection.query(`
      CREATE TABLE exam_final_position_holders (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_no VARCHAR(24) NOT NULL DEFAULT '',
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        scheme_version INT NOT NULL DEFAULT 1,
        rank_scope VARCHAR(20) NOT NULL DEFAULT 'Class-wide',
        position_no INT NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        section VARCHAR(20) NOT NULL DEFAULT '',
        roll_number VARCHAR(20) NOT NULL DEFAULT '',
        final_percentage DECIMAL(6,2) NULL,
        grade VARCHAR(12) NOT NULL DEFAULT '',
        exams_entered INT NOT NULL DEFAULT 0,
        exams_total INT NOT NULL DEFAULT 0,
        tie_note VARCHAR(255) NOT NULL DEFAULT '',
        status ENUM('Draft','Approved','Published') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        eligibility_rule VARCHAR(60) NOT NULL DEFAULT '',
        tie_policy VARCHAR(60) NOT NULL DEFAULT '',
        eligible_count INT NOT NULL DEFAULT 0,
        excluded_count INT NOT NULL DEFAULT 0,
        top_count INT NOT NULL DEFAULT 3,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        published_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        KEY idx_efph_scheme (scheme_id, version, position_no)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("exam_final_position_holders created");
  }

  /* top-N is a per-run setting: restoring it from max(position_no) breaks
     under Equal rank ties (positions 1,2,2 -> 2), so persist it explicitly. */
  if (!(await columnExists(connection, "exam_final_position_holders", "top_count"))) {
    await connection.query(
      "ALTER TABLE exam_final_position_holders ADD COLUMN top_count INT NOT NULL DEFAULT 3 AFTER excluded_count",
    );
    console.log("exam_final_position_holders.top_count added");
  }

  if (!(await tableExists(connection, "exam_final_position_events"))) {
    await connection.query(`
      CREATE TABLE exam_final_position_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(120) NOT NULL,
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(400) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_efpe_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("exam_final_position_events created");
  }

  await connection.end();
  console.log("exam final position holders applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
