/**
 * Cleanup for the Print Balance Sheet demo/test round.
 *
 * Removes: the PAY-STMT-DEMO test payment, the test-printed
 * balance_statements rows, and restores demo invoice 32 to Issued with a
 * zero paid amount.
 *
 * Keeps: the balance_statements table and the seeded configuration - both
 * are production surfaces.
 *
 * Usage: node scripts/cleanup-print-balance-sheet-demo.js   (safe to re-run)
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

  await conn
    .query(
      `DELETE FROM fee_payment_notifications WHERE receipt_id IN
         (SELECT id FROM fee_payments WHERE reference = 'PAY-STMT-DEMO')`,
    )
    .catch(() => {});
  const [payments] = await conn.query(`DELETE FROM fee_payments WHERE reference = 'PAY-STMT-DEMO'`);
  console.log("deleted fee_payments PAY-STMT-DEMO:", payments.affectedRows);

  const [statements] = await conn.query(`DELETE FROM balance_statements WHERE entity_ref IN ('FAM-2026-0001', 'EF-2026-0001')`);
  console.log("deleted balance_statements demo rows:", statements.affectedRows);

  await conn.query(
    `UPDATE fee_invoices SET paid_amount = 0, status = 'Issued' WHERE id = 32 AND invoice_no = 'INV-DEMO-0001'`,
  );
  console.log("restored invoice 32 to Issued, paid 0");

  const [left] = await conn.query(
    `SELECT (SELECT COUNT(*) FROM balance_statements) AS statements,
            (SELECT COUNT(*) FROM fee_payments WHERE reference = 'PAY-STMT-DEMO') AS payments,
            (SELECT CONCAT(invoice_no, ' ', paid_amount, ' ', status) FROM fee_invoices WHERE id = 32) AS invoice32`,
  );
  console.log("verify:", JSON.stringify(left[0]));

  await conn.end();
  console.log("cleanup done.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
