/**
 * Accounts Settlement (PRD: accounting > accounts settlement).
 *
 *   "Student/family/staff ya cashier account*, cutoff*, reason* choose >
 *    ledger reconcile > unmatched items, advance, refundable deposit aur
 *    balance inspect > proposed allocation/credit/write-off/refund/cash
 *    handover lines prepare > approver authorize > post linked entries >
 *    settlement statement. Balanced offset account required; write-off
 *    ko cash payment na dikhayein. Closed-period changes next open
 *    period mein linked adjustment se hon."
 *
 * What this installs, mirroring the module patterns already in the
 * house (fee_adjustments from the decrement batch, advance apply/refund
 * from manage-advance-fee, direct collections from direct-payment):
 *
 *   fee_settlements        one settlement document: account type
 *                          (Student/Family/Staff/Cashier), account
 *                          reference, cutoff date, reason, the REQUIRED
 *                          balanced offset account, and the approval
 *                          trail (Draft -> Pending Approval -> Posted /
 *                          Rejected).
 *   fee_settlement_lines   every proposed line (Allocation / Credit /
 *                          Write-Off / Refund / Cash Handover) with its
 *                          target and amount.
 *
 * POSTING (on authorize, one transaction, linked by txn_ref):
 *
 *   Allocation        advance money settles an invoice: a 'Advance'
 *                     METHOD fee_payments row (NO cash receipt - the
 *                     cash was already received), refreshInvoice, an
 *                     Advance Applied ledger set.
 *   Credit            fee_adjustments 'Credit Adjustment' applied + a
 *                     balanced settlement ledger set (contra side).
 *   Write-Off         fee_adjustments credit marked WRITE-OFF + ledger
 *                     debits 'Write-Off Expense' - NEVER a cash method
 *                     row, so no statement can dress it as a payment.
 *   Refund            fee_advances.refunded_amount grows + Advance
 *                     Liability settles into the chosen offset account.
 *   Cash Handover     pure ledger: Cash -> the offset account. No
 *                     receipt, no invoice, no refund row.
 *
 * Closed period: a settlement whose cutoff falls in a CLOSED billing
 * month (no open invoices and charges frozen there) still posts, but its
 * invoice-side effect is stamped with the settlement reference so the
 * next open period carries it as a LINKED adjustment.
 *
 * Usage: node scripts/apply-accounts-settlement.js   (safe to re-run)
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

  if (!(await hasTable(conn, "fee_settlements"))) {
    await conn.query(`
      CREATE TABLE fee_settlements (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        settlement_no VARCHAR(32) NULL,
        account_type ENUM('Student', 'Family', 'Staff', 'Cashier') NOT NULL,
        account_ref VARCHAR(64) NOT NULL,
        account_name VARCHAR(160) NOT NULL,
        campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
        cutoff_date DATE NOT NULL,
        offset_account VARCHAR(60) NOT NULL,
        reason VARCHAR(255) NOT NULL,
        status ENUM('Draft', 'Pending Approval', 'Posted', 'Rejected') NOT NULL DEFAULT 'Draft',
        total_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        notes VARCHAR(255) NULL,
        requested_by VARCHAR(120) NULL,
        submitted_at DATETIME NULL,
        authorized_at DATETIME NULL,
        authorized_by VARCHAR(120) NULL,
        decided_at DATETIME NULL,
        decision_reason VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_fs_account (account_type, account_ref),
        KEY idx_fs_status (status)
      )`);
    console.log("created: fee_settlements");
  } else {
    console.log("exists: fee_settlements");
  }

  if (!(await hasTable(conn, "fee_settlement_lines"))) {
    await conn.query(`
      CREATE TABLE fee_settlement_lines (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        settlement_id INT UNSIGNED NOT NULL,
        line_no SMALLINT UNSIGNED NOT NULL,
        line_type ENUM('Allocation', 'Credit', 'Write-Off', 'Refund', 'Cash Handover') NOT NULL,
        target_invoice_id BIGINT UNSIGNED NULL,
        target_invoice_no VARCHAR(32) NULL,
        target_advance_id INT UNSIGNED NULL,
        target_advance_no VARCHAR(24) NULL,
        target_ref VARCHAR(80) NULL,
        amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        posted_at DATETIME NULL,
        posted_result VARCHAR(120) NULL,
        KEY idx_fsl_settlement (settlement_id)
      )`);
    console.log("created: fee_settlement_lines");
  } else {
    console.log("exists: fee_settlement_lines");
  }

  /* the ledger needs a home for the settlement transaction type */
  const [txnCols] = await conn.query("SHOW COLUMNS FROM fee_ledger_entries LIKE 'txn_type'");
  const txnType = String(txnCols[0]?.Type || "");
  if (txnType.includes("enum") && !txnType.includes("Settlement")) {
    await conn.query(
      "ALTER TABLE fee_ledger_entries MODIFY COLUMN txn_type ENUM('Billing','Collection','Adjustment','Reversal','Refund','Advance','Advance Received','Advance Applied','Advance Refund','Settlement') NOT NULL",
    );
    console.log("altered: fee_ledger_entries.txn_type += 'Settlement'");
  } else {
    console.log("txn_type: " + (txnType.includes("Settlement") ? "already includes Settlement" : txnType));
  }

  await conn.end();
  console.log("accounts settlement applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
