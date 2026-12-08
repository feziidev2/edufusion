/**
 * Fee Installments demo cleanup (PRD: accounting > fee installments).
 *
 * Removes every test artifact the fee-installments browser test created and
 * restores the demo invoice to how it sat before the test:
 *
 *   - fee_payment_notifications queued by the reminder test
 *   - the PAY-TEST-001 cash payment and its effect on invoice 33
 *   - all fee_installments lines and fee_installment_schedules versions
 *   - invoice 33 back to paid 0.00 / Issued / its original due date 2026-10-28
 *
 * Invoice INV-2026-0001 (id 16) is never touched - it has no test artifacts.
 *
 * Usage: node scripts/cleanup-fee-installments-demo.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "schoollms",
  });

  // 1. the reminder notifications (their message contains the word "installment")
  const [notes] = await conn.query(
    `DELETE FROM fee_payment_notifications WHERE message LIKE '%installment%'`,
  );
  console.log(`notifications removed: ${notes.affectedRows}`);

  // 2. the test payment + the invoice it moved
  const [payments] = await conn.query(
    `DELETE FROM fee_payments WHERE reference = 'PAY-TEST-001'`,
  );
  console.log(`payments removed: ${payments.affectedRows}`);

  // 3. installment lines and every schedule version
  const [lines] = await conn.query(`DELETE FROM fee_installments`);
  console.log(`installment lines removed: ${lines.affectedRows}`);
  const [schedules] = await conn.query(`DELETE FROM fee_installment_schedules`);
  console.log(`schedules removed: ${schedules.affectedRows}`);

  // 4. restore the demo invoice's money and date to the pre-test state
  await conn.query(
    `UPDATE fee_invoices SET paid_amount = 0.00, status = 'Issued', due_date = '2026-10-28' WHERE id = 33 AND invoice_no = 'INV-DEMO-0002'`,
  );
  const [restored] = await conn.query(
    `SELECT id, invoice_no, paid_amount, status, due_date FROM fee_invoices WHERE id = 33`,
  );
  console.log(`restored invoice 33: ${JSON.stringify(restored)}`);

  // 5. sanity: the real invoice and the other demos stand alone
  const [skipped] = await conn.query(
    `SELECT id, invoice_no, paid_amount, status FROM fee_invoices WHERE id = 16`,
  );
  console.log(`untouched real invoice: ${JSON.stringify(skipped)}`);

  await conn.end();
  console.log("fee installments demo cleaned.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
