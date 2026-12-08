/**
 * Removes the sample billing runs.
 *
 * Usage: node scripts/cleanup-fee-billing-demo.js
 *
 * It removes the billing jobs, the draft invoices those jobs created, their
 * fee lines, their ledger entries and the notifications that went with them.
 * The sample invoices of the Fee Payment screen (flagged is_demo = 1 on
 * fee_invoices) are NOT touched here - they have their own cleanup.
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

  const [jobs] = await conn.query("SELECT id FROM fee_billing_jobs");
  for (const job of jobs) {
    const [invoices] = await conn.query(
      "SELECT invoice_id AS invoiceId FROM fee_billing_job_records WHERE job_id = ? AND invoice_id IS NOT NULL",
      [job.id],
    );
    for (const row of invoices) {
      await conn.query("DELETE FROM fee_ledger_entries WHERE invoice_id = ?", [row.invoiceId]);
      await conn.query("DELETE FROM fee_charges WHERE invoice_id = ?", [row.invoiceId]);
      await conn.query("DELETE FROM fee_invoices WHERE id = ?", [row.invoiceId]);
    }
    await conn.query("DELETE FROM fee_billing_jobs WHERE id = ?", [job.id]);
  }

  await conn.query("DELETE FROM fee_payment_notifications WHERE receipt_id = 0");
  await conn.query("DELETE FROM fee_ledger_entries WHERE txn_type = 'Billing' AND invoice_id NOT IN (SELECT id FROM fee_invoices)");

  const [left] = await conn.query("SELECT COUNT(*) AS n FROM fee_billing_jobs");
  console.log(`billing jobs left: ${left[0].n}`);
  await conn.end();
  console.log("billing sample data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
