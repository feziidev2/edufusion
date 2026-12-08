/**
 * Fee Installments (PRD: accounting > fee installments).
 *
 *   "Issued unpaid invoice select > installment count*, dates* aur
 *    amounts* enter > sum remaining balance se match > authorized
 *    approval > schedule save. Original total unchanged; installment
 *    reminders apni due dates par. Paid installments edit na hon;
 *    schedule revision history ho. Overdue reporting installment due
 *    dates follow kare, poore future balance ko overdue na bole."
 *
 * What this installs:
 *
 *   fee_installment_schedules   one row per schedule VERSION, every
 *                               save a fresh row: draft in 'Pending
 *                               Approval', live once 'Approved', and
 *                               the older version moves to 'Superseded'
 *                               at that moment - the history is the
 *                               table itself.
 *
 *   fee_installments            the plan's lines, each with its own due
 *                               date and amount. A line is derived as
 *                               paid from the money actually posted
 *                               against the invoice walking the lines
 *                               in sequence, so a paid line can never be
 *                               quietly erased: a revision must repeat
 *                               it exactly.
 *
 * The invoice's own total is never touched. When a schedule is
 * approved, the invoice's due date is re-pointed at the earliest unpaid
 * installment, which is what keeps overdue reporting on the installment
 * dates instead of shouting the whole future balance overdue.
 *
 * Usage: node --env-file=.env.local scripts/apply-fee-installments.js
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
    CREATE TABLE IF NOT EXISTS fee_installment_schedules (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      invoice_id BIGINT UNSIGNED NOT NULL,
      invoice_no VARCHAR(32) NOT NULL,
      admission_no VARCHAR(32) NOT NULL,
      student_name VARCHAR(160) NOT NULL,
      class_name VARCHAR(60) NULL,
      family_code VARCHAR(32) NULL,
      campus VARCHAR(100) NULL,
      original_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      balance_total DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      line_count INT NOT NULL DEFAULT 0,
      version INT NOT NULL DEFAULT 1,
      status ENUM('Pending Approval', 'Approved', 'Superseded', 'Cancelled', 'Deleted') NOT NULL DEFAULT 'Pending Approval',
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      deleted_by VARCHAR(120) NULL,
      deleted_at DATETIME NULL,
      deletion_note VARCHAR(255) NULL,
      note VARCHAR(255) NULL,
      created_by VARCHAR(120) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_finv_invoice (invoice_id),
      KEY idx_finv_status (status),
      KEY idx_finv_admission (admission_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_installment_schedules");

  const [deletionColumns] = await conn.query("SHOW COLUMNS FROM fee_installment_schedules LIKE 'deleted_at'");
  if (!deletionColumns.length) {
    await conn.query(`
      ALTER TABLE fee_installment_schedules
        MODIFY COLUMN status ENUM('Pending Approval', 'Approved', 'Superseded', 'Cancelled', 'Deleted') NOT NULL DEFAULT 'Pending Approval',
        ADD COLUMN deleted_by VARCHAR(120) NULL,
        ADD COLUMN deleted_at DATETIME NULL,
        ADD COLUMN deletion_note VARCHAR(255) NULL
    `);
  }
  const [originalDateColumns] = await conn.query("SHOW COLUMNS FROM fee_invoices LIKE 'installment_base_due_date'");
  if (!originalDateColumns.length) {
    await conn.query("ALTER TABLE fee_invoices ADD COLUMN installment_base_due_date DATE NULL");
  }

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_installments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      schedule_id BIGINT UNSIGNED NOT NULL,
      invoice_id BIGINT UNSIGNED NOT NULL,
      seq INT NOT NULL,
      due_date DATE NOT NULL,
      amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_finst_line (schedule_id, seq),
      KEY idx_finst_invoice (invoice_id),
      KEY idx_finst_due (due_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_installments");

  await conn.end();
  console.log("fee installments applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
