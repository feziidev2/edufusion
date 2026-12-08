/**
 * Bulk Fee Payment demo cleanup - restores the exact pre-feature seed state.
 *
 *   - fee_bulk_payment_rows / fee_bulk_payment_batches  (all BPB-% demo batches)
 *   - fee_direct_payments  receipts (BULK-% or note "Bulk batch %")
 *   - fee_payments  postings created by the bulk flow (reference BULK-% or note "Bulk batch %")
 *   - fee_ledger_entries  (txn_ref BULK-%)
 *   - fee_invoices 32/33/34 restored to paid_amount 0 / status Issued
 *
 * Invoice 16 (INV-2026-0001) and the 8 seed fee structures are never touched.
 * Usage: node scripts/cleanup-bulk-fee-payment-demo.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const c = await mysql.createConnection({ host: "127.0.0.1", user: "root", password: process.env.DB_PASSWORD || "", database: "schoollms", dateStrings: true });

  const [batchIds] = await c.query("SELECT id, batch_reference FROM fee_bulk_payment_batches");
  const [dpIds] = await c.query("SELECT id, payment_no FROM fee_direct_payments WHERE payment_no LIKE 'BULK-%' OR COALESCE(note, '') LIKE 'Bulk batch %'");

  // postings + receipts + ledger first, then the batch/row tables
  const [delPayments] = await c.query("DELETE FROM fee_payments WHERE reference LIKE 'BULK-%' OR COALESCE(notes, '') LIKE 'Bulk batch %'");
  const [delDirect] = await c.query("DELETE FROM fee_direct_payments WHERE payment_no LIKE 'BULK-%' OR COALESCE(note, '') LIKE 'Bulk batch %'");
  const [delLedger] = await c.query("DELETE FROM fee_ledger_entries WHERE txn_ref LIKE 'BULK-%'");
  const [delRows] = await c.query("DELETE FROM fee_bulk_payment_rows");
  const [delBatches] = await c.query("DELETE FROM fee_bulk_payment_batches");

  // invoices back to their pre-demo state
  await c.query("UPDATE fee_invoices SET paid_amount = 0, status = 'Issued' WHERE id IN (32, 33, 34)");

  console.log(JSON.stringify({
    batchesSeen: batchIds.length,
    directPaymentsSeen: dpIds.length,
    deletedPayments: delPayments.affectedRows,
    deletedDirectPayments: delDirect.affectedRows,
    deletedLedger: delLedger.affectedRows,
    deletedRows: delRows.affectedRows,
    deletedBatches: delBatches.affectedRows,
  }, null, 1));

  // final verification
  const [counts] = await c.query(
    `SELECT
       (SELECT COUNT(*) FROM fee_bulk_payment_batches) AS batches,
       (SELECT COUNT(*) FROM fee_bulk_payment_rows) AS rowTotal,
       (SELECT COUNT(*) FROM fee_direct_payments WHERE payment_no LIKE 'BULK-%') AS receipts,
       (SELECT COUNT(*) FROM fee_payments) AS feePayments,
       (SELECT COUNT(*) FROM fee_ledger_entries) AS ledger,
       (SELECT COUNT(*) FROM fee_invoices WHERE id IN (32, 33, 34) AND paid_amount = 0 AND status = 'Issued') AS invoicesReset,
       (SELECT COUNT(*) FROM fee_structures WHERE status = 'Active') AS activeStructures`,
  );
  console.log("final counts:", JSON.stringify(counts[0]));
  const [inv] = await c.query("SELECT id, invoice_no, total, paid_amount, status FROM fee_invoices WHERE id IN (32, 33, 34) ORDER BY id");
  inv.forEach((r) => console.log(JSON.stringify(r)));
  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });
