/**
 * Cleanup for the Direct Payment - Custom Payment demo round.
 *
 * Removes every trace of the demo receipts made through
 * /accounting/direct-payment/custom-payment and restores the demo
 * invoices to their pre-round state:
 *
 *   1. the receipt rows (fee_custom_payments by payment_no);
 *   2. their settlement rows (fee_payments by reference = payment_no);
 *   3. their ledger entries (fee_ledger_entries by txn_ref);
 *   4. the queued notification rows;
 *   5. the one settled demo invoice recalculated back to what it was
 *      before the round (0 paid / Issued).
 *
 * Usage: node scripts/cleanup-custom-payment-demo.js   (peek with --list)
 */
const mysql = require("mysql2/promise");

const PAYMENT_NOS = ["CUS-2026-000001", "CUS-2026-000002", "CUS-2026-000003"];
/** The invoice CUS-2026-000002 had walked onto (INV-DEMO-0001). */
const TOUCHED_INVOICES = [32];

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
    const [p] = await conn.query(`SELECT payment_no, status FROM fee_custom_payments WHERE payment_no IN (?)`, [PAYMENT_NOS]);
    console.log("custom payments:", JSON.stringify(p));
    const [f] = await conn.query(`SELECT reference, status, COUNT(*) AS n FROM fee_payments WHERE reference IN (?) GROUP BY reference, status`, [PAYMENT_NOS]);
    console.log("fee_payments:", JSON.stringify(f));
    const [l] = await conn.query(`SELECT txn_type, txn_ref, COUNT(*) AS n FROM fee_ledger_entries WHERE txn_ref IN (?) GROUP BY txn_type, txn_ref`, [PAYMENT_NOS]);
    console.log("ledger:", JSON.stringify(l));
    await conn.end();
    return;
  }

  await conn.beginTransaction();

  const deleted = { headers: 0, payments: 0, ledger: 0, notifications: 0 };

  const [headers] = await conn.query(`DELETE FROM fee_custom_payments WHERE payment_no IN (?)`, [PAYMENT_NOS]);
  deleted.headers += headers.affectedRows || 0;

  const [payments] = await conn.query(`DELETE FROM fee_payments WHERE reference IN (?)`, [PAYMENT_NOS]);
  deleted.payments += payments.affectedRows || 0;

  const [ledger] = await conn.query(`DELETE FROM fee_ledger_entries WHERE txn_ref IN (?)`, [PAYMENT_NOS]);
  deleted.ledger += ledger.affectedRows || 0;

  const [notifications] = await conn.query(
    `DELETE FROM fee_payment_notifications WHERE message LIKE '%CUS-2026-000001%' OR message LIKE '%CUS-2026-000002%' OR message LIKE '%CUS-2026-000003%'`,
  );
  deleted.notifications += notifications.affectedRows || 0;

  // the demo invoice the round touched: back to nothing paid / Issued
  for (const invoiceId of TOUCHED_INVOICES) {
    await conn.query(
      `UPDATE fee_invoices SET paid_amount = 0, status = 'Issued' WHERE id = ?`,
      [invoiceId],
    );
  }

  await conn.commit();
  await conn.end();

  console.log("deleted:", JSON.stringify(deleted));
  console.log(`demo invoices restored: ${TOUCHED_INVOICES.length}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
