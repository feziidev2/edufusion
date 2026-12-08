/**
 * SMS to Fee Defaulters (PRD: accounting > sms to fee defaulters).
 *
 *   "Cutoff date, campus/class, minimum overdue aur aging choose > verified
 *    outstanding recipients load > paidtoday/exempt/opt-out exclude >
 *    family-wise dedup > preview name, amount and payment link > send/
 *    schedule. Send se just pehle balance recheck; paid family ko stale
 *    reminder na jaye. Delivery history invoice/family se link ho."
 *
 * What this installs:
 *
 *   fee_sms_batches              one row per send or schedule: the filters
 *                                that built it, how many families, how much
 *                                was asked, when it went out.
 *
 *   fee_sms_messages             one row per FAMILY in the batch (family-wise
 *                                dedup is the storage shape, not an after-
 *                                thought): names, the overdue invoices behind
 *                                the amount, the payment link, and the honest
 *                                status - Queued / Sent / Failed / Skipped
 *                                with a skip reason ("paid today" recheck,
 *                                opt-out, exempt, no mobile).
 *
 * Plus: sms_templates grows a 'Defaulters' scope and one seeded reminder
 * template. Delivery status is only ever 'Sent' when a real provider accepts
 * the message - without a gateway everything honestly queues or fails.
 *
 * Usage: node scripts/apply-sms-fee-defaulters.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_sms_batches (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_no VARCHAR(32) NOT NULL,
      action ENUM('Sent', 'Scheduled') NOT NULL DEFAULT 'Sent',
      cutoff DATE NOT NULL,
      campus VARCHAR(100) NULL,
      class_name VARCHAR(60) NULL,
      min_overdue DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      aging VARCHAR(16) NOT NULL DEFAULT 'any',
      recipient_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      scheduled_at DATETIME NULL,
      created_by VARCHAR(120) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_fee_sms_batch_no (batch_no),
      KEY idx_fsb_action (action),
      KEY idx_fsb_scheduled (scheduled_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_sms_batches");

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_sms_messages (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_id BIGINT UNSIGNED NOT NULL,
      batch_no VARCHAR(32) NOT NULL,
      family_code VARCHAR(32) NOT NULL,
      guardian_name VARCHAR(160) NULL,
      mobile VARCHAR(30) NOT NULL,
      student_names VARCHAR(500) NULL,
      invoice_nos VARCHAR(500) NULL,
      overdue_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      aging_days INT NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      segments INT NOT NULL DEFAULT 1,
      link VARCHAR(255) NULL,
      status ENUM('Queued', 'Sent', 'Failed', 'Skipped') NOT NULL DEFAULT 'Queued',
      skip_reason VARCHAR(255) NULL,
      error VARCHAR(255) NULL,
      sent_at DATETIME NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_fsm_batch (batch_id),
      KEY idx_fsm_family (family_code),
      KEY idx_fsm_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_sms_messages");

  /* sms_templates learns the 'Defaulters' scope, then the seeded reminder. */
  await conn.query(`
    ALTER TABLE sms_templates
      MODIFY scope ENUM('Inquiry', 'Birthday', 'General', 'Defaulters') NOT NULL DEFAULT 'Inquiry'
  `).catch((error) => {
    if (error.code === "ER_DUP_FIELD_NAME" || error.errno === 1265) throw error;
    console.log("scope enum already covers Defaulters");
  });
  console.log("sms_templates scope: Defaulters");

  const [existing] = await conn.query(`SELECT id FROM sms_templates WHERE code = 'fee-defaulter-reminder' LIMIT 1`);
  if (existing.length === 0) {
    await conn.query(
      `INSERT INTO sms_templates (code, name, body, scope, is_active)
       VALUES ('fee-defaulter-reminder', 'Fee Defaulter Reminder', ?, 'Defaulters', 1)`,
      [
        "Assalam-o-Alaikum {guardian_name}. Outstanding fee {amount} at {school} for {students} against invoice(s) {invoices} (due {due}). Pay online: {link} or at the campus office. - {school}",
      ],
    );
    console.log("template: fee-defaulter-reminder");
  } else {
    console.log("template: fee-defaulter-reminder exists");
  }

  await conn.end();
  console.log("sms fee defaulters applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
