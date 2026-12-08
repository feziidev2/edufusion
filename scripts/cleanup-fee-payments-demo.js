/**
 * Removes the Fee Payment sample data.
 *
 * Usage: node scripts/cleanup-fee-payments-demo.js
 *
 * Only sample rows are touched: the invoices flagged is_demo = 1, the
 * requests, receipts, events and refunds that belong to them, and the
 * payment ledger rows against those sample invoices. A real bill, a real
 * payment and the school policy are never touched.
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

  const steps = [
    "DELETE n FROM fee_payment_notifications n JOIN fee_receipts r ON r.id = n.receipt_id WHERE r.is_demo = 1",
    "DELETE FROM fee_receipts WHERE is_demo = 1",
    "DELETE a FROM fee_payment_allocations a JOIN fee_payment_requests q ON q.id = a.request_id WHERE q.is_demo = 1",
    "DELETE e FROM fee_payment_events e JOIN fee_payment_requests q ON q.id = e.request_id WHERE q.is_demo = 1",
    "DELETE FROM fee_payment_requests WHERE is_demo = 1",
    "DELETE FROM fee_refunds WHERE refund_no LIKE 'RFN-DEMO%'",
    "DELETE FROM fee_payments WHERE invoice_id IN (SELECT id FROM fee_invoices WHERE is_demo = 1)",
    "DELETE FROM fee_invoice_items WHERE invoice_id IN (SELECT id FROM fee_invoices WHERE is_demo = 1)",
    "DELETE FROM fee_invoices WHERE is_demo = 1",
  ];

  for (const step of steps) {
    const [result] = await conn.query(step);
    console.log(`${step} -> ${result.affectedRows} row(s)`);
  }

  await conn.end();
  console.log("fee payment sample data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
