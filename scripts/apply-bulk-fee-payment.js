/**
 * Bulk Fee Payment (PRD: accounting > bulk fee payment).
 *
 *   "Template columns: student/admission ID, invoice number, paid amount,
 *    date, method, receiving account, bank/external reference. Upload >
 *    match invoices > duplicates/overpayments/unmatched rows flag >
 *    preview totals > confirm valid rows > individual payments/receipts
 *    create. File batch aur row reference idempotent hon; error rows
 *    export. Posted rows rollback ke bajaye approved reversal."
 *
 * What this adds - mirroring the bulk-admission import pattern
 * (admission_imports / admission_import_rows):
 *
 *   fee_bulk_payment_batches   one uploaded FILE. batch_reference is a hash
 *                              of the file's content, so re-uploading the
 *                              same file is idempotent - the same batch
 *                              comes back, nothing double posts.
 *   fee_bulk_payment_rows      every parsed row with its matched invoice,
 *                              its row status (Valid / Warning / Error),
 *                              the flagged issues as JSON, and after
 *                              confirm, the receipt it became
 *                              (fee_direct_payments payment_no).
 *
 * The individual receipts + fee_payments ledger rows are written by the API
 * (one fee_direct_payments receipt per valid row, one fee_payments posting
 * per invoice, balanced fee_ledger_entries). A posted row is never deleted:
 * its only exit is an APPROVED REVERSAL.
 *
 * Usage: node scripts/apply-bulk-fee-payment.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

async function hasTable(conn, table) {
  const [rows] = await conn.query("SHOW TABLES LIKE ?", [table]);
  return rows.length > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  if (!(await hasTable(conn, "fee_bulk_payment_batches"))) {
    await conn.query(`
      CREATE TABLE fee_bulk_payment_batches (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        batch_reference VARCHAR(40) NOT NULL UNIQUE,
        campus VARCHAR(100) NOT NULL,
        file_name VARCHAR(255) NULL,
        status ENUM('Pending Confirmation', 'Completed', 'Completed With Errors', 'Reversed') NOT NULL DEFAULT 'Pending Confirmation',
        total_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        valid_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        warning_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        error_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        posted_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        reversed_rows SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        posted_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        reversed_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        notes VARCHAR(255) NULL,
        created_by VARCHAR(120) NULL,
        confirmed_at DATETIME NULL,
        confirmed_by VARCHAR(120) NULL,
        reversed_at DATETIME NULL,
        reversed_by VARCHAR(120) NULL,
        reverse_reason VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    console.log("created: fee_bulk_payment_batches");
  } else {
    console.log("exists: fee_bulk_payment_batches");
  }

  if (!(await hasTable(conn, "fee_bulk_payment_rows"))) {
    await conn.query(`
      CREATE TABLE fee_bulk_payment_rows (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        batch_id INT UNSIGNED NOT NULL,
        row_no SMALLINT UNSIGNED NOT NULL,
        external_reference VARCHAR(64) NULL,
        admission_no_in VARCHAR(32) NULL,
        invoice_no_in VARCHAR(32) NULL,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
        payment_date DATE NULL,
        method_in VARCHAR(40) NULL,
        receiving_account VARCHAR(80) NULL,
        bank_reference VARCHAR(80) NULL,
        matched_invoice_id BIGINT UNSIGNED NULL,
        matched_admission_no VARCHAR(32) NULL,
        student_name VARCHAR(160) NULL,
        class_name VARCHAR(60) NULL,
        invoice_total DECIMAL(12, 2) NULL,
        invoice_paid DECIMAL(12, 2) NULL,
        row_status ENUM('Valid', 'Warning', 'Error') NOT NULL DEFAULT 'Error',
        issues JSON NULL,
        payment_no VARCHAR(32) NULL,
        payment_id BIGINT UNSIGNED NULL,
        processed_at DATETIME NULL,
        reversed_at DATETIME NULL,
        UNIQUE KEY batch_row (batch_id, row_no),
        KEY batch_ref (external_reference)
      )`);
    console.log("created: fee_bulk_payment_rows");
  } else {
    console.log("exists: fee_bulk_payment_rows");
  }

  await conn.end();
  console.log("bulk fee payment applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
