const mysql = require("mysql2/promise");

async function exists(connection, name) {
  const [rows] = await connection.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [name]);
  return Number(rows[0].n) > 0;
}

(async () => {
  const connection = await mysql.createConnection({ host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "schoollms" });
  if (!(await exists(connection, "exam_mark_sms_batches"))) await connection.query(`CREATE TABLE exam_mark_sms_batches (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_no VARCHAR(32) NOT NULL, exam_id BIGINT UNSIGNED NOT NULL, exam_no VARCHAR(32) NOT NULL DEFAULT '', exam_name VARCHAR(150) NOT NULL DEFAULT '', class_name VARCHAR(60) NOT NULL DEFAULT '', subject_name VARCHAR(120) NOT NULL DEFAULT '', assessment_date DATE NULL,
    message_kind VARCHAR(30) NOT NULL DEFAULT 'Summary', template_body TEXT NOT NULL, recipient_count INT NOT NULL DEFAULT 0, skipped_count INT NOT NULL DEFAULT 0, queued_count INT NOT NULL DEFAULT 0, sent_count INT NOT NULL DEFAULT 0, failed_count INT NOT NULL DEFAULT 0, provider VARCHAR(100) NOT NULL DEFAULT '', created_by VARCHAR(120) NOT NULL DEFAULT '', created_by_id BIGINT UNSIGNED NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_exam_sms_batch (batch_no), KEY idx_exam_sms_batch_exam (exam_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  if (!(await exists(connection, "exam_mark_sms_messages"))) await connection.query(`CREATE TABLE exam_mark_sms_messages (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_id BIGINT UNSIGNED NOT NULL, batch_no VARCHAR(32) NOT NULL DEFAULT '', exam_id BIGINT UNSIGNED NOT NULL, exam_name VARCHAR(150) NOT NULL DEFAULT '', student_id BIGINT UNSIGNED NOT NULL, admission_no VARCHAR(40) NOT NULL DEFAULT '', full_name VARCHAR(120) NOT NULL DEFAULT '', section VARCHAR(20) NOT NULL DEFAULT '', roll_number VARCHAR(20) NOT NULL DEFAULT '', guardian_name VARCHAR(120) NOT NULL DEFAULT '', guardian_mobile VARCHAR(32) NOT NULL DEFAULT '', entry_status VARCHAR(30) NOT NULL DEFAULT '', obtained DECIMAL(8,2) NULL, max_marks DECIMAL(8,2) NULL, percentage DECIMAL(6,2) NULL, grade VARCHAR(12) NOT NULL DEFAULT '', body TEXT NULL, result_token VARCHAR(64) NULL, status ENUM('Queued','Sent','Failed','Skipped') NOT NULL DEFAULT 'Queued', skip_reason VARCHAR(255) NOT NULL DEFAULT '', error VARCHAR(255) NULL, sent_at DATETIME NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_exam_sms_token (result_token), KEY idx_exam_sms_message_batch (batch_id, status), KEY idx_exam_sms_duplicate (exam_id, student_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await connection.end();
  console.log("exam mark SMS tables applied.");
})().catch((error) => { console.error(error); process.exit(1); });
