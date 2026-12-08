/**
 * Cleanup for the Direct Payment - Student Payment demo round.
 *
 * Removes every trace of the demo collections made through
 * /accounting/direct-payment/student-payment and restores the demo
 * invoices to their issued, unpaid state:
 *
 *   1. the advance created by a receipt's overpay part (fee_advances by
 *      admission + amount + counter purpose), only while untouched;
 *   2. the receipt rows (fee_direct_payments by payment_no);
 *   3. their settlement rows (fee_payments by reference = payment_no);
 *   4. their ledger entries (fee_ledger_entries by txn_ref, plus the
 *      Collection / Refund / Reversal rows carrying that reference);
 *   5. the queued notification rows;
 *   6. the invoices recalculated back from zero.
 *
 * Usage: node scripts/cleanup-direct-payment-demo.js   (list before wipe with --list)
 */
const mysql = require("mysql2/promise");

const PAYMENT_NOS = [
  "CCL-2026-000001",
  "CCL-2026-000002",
];

const LIST_ONLY = process.argv.includes("--list");

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  if (LIST_ONLY) {
    const [p] = await conn.query(`SELECT payment_no, status FROM fee_direct_payments WHERE payment_no IN (?)`, [PAYMENT_NOS]);
    console.log("direct payments:", JSON.stringify(p));
    const [f] = await conn.query(`SELECT reference, status, COUNT(*) AS n FROM fee_payments WHERE reference IN (?) GROUP BY reference, status`, [PAYMENT_NOS]);
    console.log("fee_payments:", JSON.stringify(f));
    const [l] = await conn.query(`SELECT txn_type, txn_ref, COUNT(*) AS n FROM fee_ledger_entries WHERE txn_ref IN (?) GROUP BY txn_type, txn_ref`, [PAYMENT_NOS]);
    console.log("ledger:", JSON.stringify(l));
    await conn.end();
    return;
  }

  await conn.beginTransaction();

  let deleted = { advances: 0, headers: 0, payments: 0, ledger: 0, notifications: 0 };

  // the advance rows the overpay parts created (untouched only)
  for (const paymentNo of PAYMENT_NOS) {
    const [headers] = await conn.query(
      `SELECT advance_id FROM fee_direct_payments WHERE payment_no = ? AND advance_id IS NOT NULL`,
      [paymentNo],
    );
    for (const header of headers) {
      const advanceId = Number(header.advance_id);
      const [allocRows] = await conn.query(
        `SELECT COALESCE(SUM(amount), 0) AS allocated FROM fee_advance_allocations WHERE advance_id = ?`,
        [advanceId],
      );
      const allocated = Number(allocRows[0].allocated) || 0;
      if (allocated > 0.005) {
        console.log(`advance ${advanceId} has ${allocated} allocated - left in place`);
        continue;
      }
      await conn.query(`DELETE FROM fee_advances WHERE id = ?`, [advanceId]);
      deleted.advances += 1;
    }
  }

  // the receipt rows themselves
  const [headers] = await conn.query(
    `DELETE FROM fee_direct_payments WHERE payment_no IN (?)`,
    [PAYMENT_NOS],
  );
  deleted.headers += headers.affectedRows || 0;

  // settlement rows and ledger, by the receipt numbers
  const [payments] = await conn.query(`DELETE FROM fee_payments WHERE reference IN (?)`, [PAYMENT_NOS]);
  deleted.payments += payments.affectedRows || 0;

  const [ledger] = await conn.query(`DELETE FROM fee_ledger_entries WHERE txn_ref IN (?)`, [PAYMENT_NOS]);
  deleted.ledger += ledger.affectedRows || 0;

  const [notifications] = await conn.query(
    `DELETE FROM fee_payment_notifications WHERE message LIKE '%CCL-2026-000001%' OR message LIKE '%CCL-2026-000002%'`,
  );
  deleted.notifications += notifications.affectedRows || 0;

  // the demo invoices recalculate back to unpaid
  const [invoices] = await conn.query(
    `SELECT id, invoice_no FROM fee_invoices WHERE invoice_no LIKE 'INV-DEMO-%'`,
  );
  for (const invoice of invoices) {
    await conn.query(
      `UPDATE fee_invoices SET paid_amount = 0, status = 'Issued' WHERE id = ?`,
      [invoice.id],
    );
  }

  await conn.commit();
  await conn.end();

  console.log("deleted:", JSON.stringify(deleted));
  console.log(`demo invoices restored: ${invoices.length}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
