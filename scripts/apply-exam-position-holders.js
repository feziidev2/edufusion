/**
 * Exam Management > Position Holders (For Particular Exam) schema.
 *
 * Creates the versioned, explainable rank snapshots used by the particular
 * exam workflow. Each position row retains the rules used to calculate it;
 * the source exam's `exam_events` table remains the audit trail.
 *
 * Idempotent: safe to run more than once.
 * Usage: node scripts/apply-exam-position-holders.js
 */
const mysql = require("mysql2/promise");

async function tableExists(connection, name) {
  const [rows] = await connection.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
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

  if (!(await tableExists(connection, "exam_position_holders"))) {
    await connection.query(`
      CREATE TABLE exam_position_holders (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        exam_id BIGINT UNSIGNED NOT NULL,
        exam_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
        max_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        pass_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        position_no INT NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        section VARCHAR(20) NOT NULL DEFAULT '',
        roll_number VARCHAR(20) NOT NULL DEFAULT '',
        obtained DECIMAL(8,2) NULL,
        percentage DECIMAL(6,2) NULL,
        tie_note VARCHAR(255) NOT NULL DEFAULT '',
        status ENUM('Draft','Approved','Published') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        eligibility_rule VARCHAR(60) NOT NULL DEFAULT '',
        tie_policy VARCHAR(60) NOT NULL DEFAULT '',
        special_rule VARCHAR(60) NOT NULL DEFAULT '',
        eligible_count INT NOT NULL DEFAULT 0,
        excluded_count INT NOT NULL DEFAULT 0,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        published_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        KEY idx_eph_exam (exam_id, version, position_no)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("exam_position_holders created");
  }

  await connection.end();
  console.log("exam position holders applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
