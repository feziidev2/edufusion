/**
 * Deleted Fees (PRD: accounting > deleted fees).
 *
 *   "Filters: student, date, fee head, void/reversal actor > cancelled draft
 *    fees aur issued void/credit adjustments inspect > reason/history
 *    dekhein. Unpaid draft restore permissions ke saath possible; posted
 *    voided invoice restore ke bajaye controlled new adjustment/document
 *    banayein. Paid fee ko delete karke payment orphan na ho."
 *
 * What this installs:
 *
 *   fee_invoices gains the void metadata the screen reports on:
 *     voided_at / voided_by / void_reason   (nullable; existing rows are
 *     untouched). Nothing else changes how invoices are read.
 *
 *   fee_deleted_fee_actions   the audit trail for what this screen DOES:
 *     when an unpaid draft is restored (Restored) and when a posted voided
 *     invoice is answered with a controlled replacement document instead of
 *     a restore (Redrafted), this records invoice, action, reason and actor.
 *     It is the reason/history surface for restores; voids carry their
 *     reason on the invoice row itself and corrections live in
 *     fee_adjustments with their own requested/approved/applied trail.
 *
 * Philosophy kept intact (fee-billing rule 9): a posted invoice is never
 * deleted or overwritten - it is corrected. Drafts (never posted) may be
 * restored by permission; posted voided invoices never come back.
 *
 * Usage: node --env-file=.env.local scripts/apply-deleted-fees.js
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

  const columns = [
    ["voided_at", "ALTER TABLE fee_invoices ADD COLUMN voided_at DATETIME NULL AFTER issued_by"],
    ["voided_by", "ALTER TABLE fee_invoices ADD COLUMN voided_by VARCHAR(120) NULL AFTER voided_at"],
    ["void_reason", "ALTER TABLE fee_invoices ADD COLUMN void_reason VARCHAR(255) NULL AFTER voided_by"],
  ];
  for (const [name, sql] of columns) {
    await conn.query(sql).then(
      () => console.log(`column: fee_invoices.${name}`),
      (error) => {
        if (error.errno === 1060) console.log(`column: fee_invoices.${name} already exists`);
        else throw error;
      },
    );
  }

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_deleted_fee_actions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      invoice_id BIGINT UNSIGNED NOT NULL,
      invoice_no VARCHAR(32) NOT NULL,
      action ENUM('Restored', 'Redrafted', 'Inspect Note') NOT NULL,
      reason VARCHAR(255) NOT NULL,
      result_invoice_no VARCHAR(32) NULL,
      actor VARCHAR(120)NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      KEY idx_fdfa_invoice (invoice_id),
      KEY idx_fdfa_actor (actor)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_deleted_fee_actions");

  const [jobInvoiceIndexes] = await conn.query(
    "SHOW INDEX FROM fee_billing_job_records WHERE Column_name = 'invoice_id' AND Seq_in_index = 1",
  );
  if (!jobInvoiceIndexes.length) {
    await conn.query("ALTER TABLE fee_billing_job_records ADD INDEX idx_fbjr_invoice (invoice_id)");
    console.log("index: fee_billing_job_records.invoice_id");
  }

  await conn.end();
  console.log("deleted fees applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
