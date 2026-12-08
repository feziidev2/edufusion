/**
 * Cleanup for the SMS-to-fee-defaulters demo/test round.
 *
 * Removes: every fee_sms_messages / fee_sms_batches row (all demo batches,
 * honest-failure and scheduled ones), the PAY-DEMO-PAIDTODAY payment, any
 * tmp opt-out row for 03324245864, and restores demo invoices 32/33 to
 * Issued with a zero paid amount and their original due dates.
 *
 * Keeps: the seeded sms_templates row 'fee-defaulter-reminder' and the
 * widened scope enum (both configuration, worth keeping).
 *
 * Usage: node scripts/cleanup-sms-fee-defaulters-demo.js   (safe to re-run)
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

  await conn.query(`DELETE FROM fee_sms_messages`);
  console.log("deleted: fee_sms_messages (all rows)");

  await conn.query(`DELETE FROM fee_sms_batches`);
  console.log("deleted: fee_sms_batches (all rows)");

  await conn
    .query(
      `DELETE FROM fee_payment_notifications WHERE receipt_id IN
         (SELECT id FROM fee_payments WHERE reference = 'PAY-DEMO-PAIDTODAY')`,
    )
    .catch(() => {});
  const [payments] = await conn.query(`DELETE FROM fee_payments WHERE reference = 'PAY-DEMO-PAIDTODAY'`);
  console.log("deleted fee_payments PAY-DEMO-PAIDTODAY:", payments.affectedRows);

  await conn.query(`UPDATE fee_invoices SET paid_amount = 0, status = 'Issued' WHERE id = 32`);
  await conn.query(`UPDATE fee_invoices SET paid_amount = 0, status = 'Issued', due_date = '2026-10-28' WHERE id = 33`);
  await conn.query(`UPDATE fee_invoices SET paid_amount = 0, status = 'Issued', due_date = '2026-11-15' WHERE id = 34`);
  console.log("restored invoices 32/33/34 to Issued with original due dates");

  await conn.query(`DELETE FROM sms_opt_outs WHERE mobile = '03324245864' AND source = 'tmp-review-defaulters'`);
  console.log("opt-out rows removed (tmp source)");

  const [batches] = await conn.query(`SELECT COUNT(*) AS n FROM fee_sms_batches`);
  const [messages] = await conn.query(`SELECT COUNT(*) AS n FROM fee_sms_messages`);
  const [invoices] = await conn.query(
    `SELECT invoice_no, total, paid_amount, status FROM fee_invoices WHERE id IN (32, 33, 34)`,
  );
  const [template] = await conn.query(`SELECT code FROM sms_templates WHERE code = 'fee-defaulter-reminder'`);
  console.log("verify batches:", batches[0].n, "messages:", messages[0].n);
  console.log("invoices:", JSON.stringify(invoices));
  console.log("template kept:", JSON.stringify(template));

  await conn.end();
  console.log("cleanup done.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
