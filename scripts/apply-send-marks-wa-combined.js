/**
 * Send Marks Via WhatsApp (Combined Result) schema.
 * Usage: node scripts/apply-send-marks-wa-combined.js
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
    host: "127.0.0.1", user: "root", password: process.env.DB_PASSWORD || "",
    database: "schoollms", dateStrings: true,
  });

  if (!(await tableExists(conn, "wa_combined_batches"))) {
    await conn.query(`
      CREATE TABLE wa_combined_batches (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        batch_no VARCHAR(24) NOT NULL,
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_no VARCHAR(24) NOT NULL DEFAULT '',
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        message_kind ENUM('Message','Document') NOT NULL DEFAULT 'Message',
        template_body TEXT NOT NULL,
        recipient_count INT NOT NULL DEFAULT 0,
        skipped_count INT NOT NULL DEFAULT 0,
        queued_count INT NOT NULL DEFAULT 0,
        sent_count INT NOT NULL DEFAULT 0,
        failed_count INT NOT NULL DEFAULT 0,
        provider VARCHAR(60) NOT NULL DEFAULT '',
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_wacb_batch_no (batch_no),
        KEY idx_wacb_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log("wa_combined_batches created");
  }

  if (!(await tableExists(conn, "wa_combined_messages"))) {
    await conn.query(`
      CREATE TABLE wa_combined_messages (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        batch_id BIGINT UNSIGNED NOT NULL,
        batch_no VARCHAR(24) NOT NULL DEFAULT '',
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        section VARCHAR(20) NOT NULL DEFAULT '',
        roll_number VARCHAR(20) NOT NULL DEFAULT '',
        guardian_name VARCHAR(120) NOT NULL DEFAULT '',
        guardian_mobile VARCHAR(30) NOT NULL DEFAULT '',
        result VARCHAR(20) NOT NULL DEFAULT '',
        combined_percentage DECIMAL(6,2) NULL,
        grade VARCHAR(12) NOT NULL DEFAULT '',
        body TEXT NULL,
        result_token VARCHAR(64) NULL,
        status ENUM('Queued','Sent','Failed','Skipped') NOT NULL DEFAULT 'Queued',
        skip_reason VARCHAR(255) NOT NULL DEFAULT '',
        error VARCHAR(255) NULL,
        sent_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_wacmsg_batch (batch_id),
        KEY idx_wacmsg_student (student_id),
        KEY idx_wacmsg_token (result_token)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log("wa_combined_messages created");
  }

  await conn.end();
  console.log("send marks via wa combined applied.");
})().catch((err) => { console.error(err); process.exit(1); });
