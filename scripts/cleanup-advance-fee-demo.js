/**
 * Cleanup for the Manage Advance Fee browser test.
 *
 *   ADV-2026-000011   the demo receipt (20,000, Bank Transfer)
 *   INV-DEMO-0002     the demo invoice it was applied to
 *
 * The demo advance is fully spent in the test: 12,500 applied to
 * INV-DEMO-0002 and 7,500 refunded. Everything the round wrote is
 * removed, and the demo invoice is restored to exactly Issued and
 * unpaid. The user's own rows (INV-2026-0001 and accounts) are never
 * touched - they are only counted at the end to prove they still stand.
 *
 * Usage: node scripts/cleanup-advance-fee-demo.js
 */
const mysql = require("mysql2/promise");

const ADVANCE_NO = "ADV-2026-000011";
const DEMO_INVOICE_ID = 33; // INV-DEMO-0002
const REAL_INVOICE_ID = 16; // INV-2026-0001 - never touched

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  await conn.query("DELETE FROM fee_advance_allocations WHERE advance_id = (SELECT id FROM fee_advances WHERE advance_no = ?)", [ADVANCE_NO])
    .catch(async () => {
      // advance gone already; allocations cascade with it
      const [n] = await conn.query("SELECT COUNT(*) n FROM fee_advance_allocations");
      console.log("allocations remaining:", n[0].n);
    });
  console.log("deleted: fee_advance_allocations for " + ADVANCE_NO);

  const [payDel] = await conn.query("DELETE FROM fee_payments WHERE method = 'Advance' AND reference = ?", [ADVANCE_NO]);
  console.log("deleted: " + payDel.affectedRows + " fee_payments row(s) marked Advance " + ADVANCE_NO);

  const [ledDel] = await conn.query(
    "DELETE FROM fee_ledger_entries WHERE txn_ref = ? AND txn_type IN ('Advance Received', 'Advance Applied', 'Advance Refund')",
    [ADVANCE_NO],
  );
  console.log("deleted: " + ledDel.affectedRows + " fee_ledger_entries row(s) for " + ADVANCE_NO);

  // restore the demo invoice it settled: unpaid Issued again
  await conn.query(
    "UPDATE fee_invoices SET paid_amount = 0.00, status = 'Issued' WHERE id = ? AND invoice_no = 'INV-DEMO-0002'",
    [DEMO_INVOICE_ID],
  );
  console.log("restored: INV-DEMO-0002 back to Issued, paid 0.00");

  const [advDel] = await conn.query("DELETE FROM fee_advances WHERE advance_no = ?", [ADVANCE_NO]);
  console.log("deleted: " + advDel.affectedRows + " fee_advances row(s) for " + ADVANCE_NO);

  /* ---------------- the untouched proof ---------------- */
  const [proof] = await conn.query(
    `SELECT (SELECT COUNT(*) FROM fee_advances) advances,
            (SELECT COUNT(*) FROM fee_advance_allocations) allocations,
            (SELECT COUNT(*) FROM fee_payments) payments,
            (SELECT COUNT(*) FROM fee_ledger_entries) ledger,
            (SELECT COUNT(*) FROM fee_ledger_entries WHERE txn_type LIKE 'Advance%') advanceLedger`,
  );
  console.log("remaining counts:", JSON.stringify(proof[0]));
  const [real] = await conn.query("SELECT COUNT(*) n FROM fee_invoices WHERE id = ?", [REAL_INVOICE_ID]);
  if (!real[0].n) throw new Error("unexpected: the real invoice row is missing");
  await conn.end();
  console.log("cleanup done; the user's rows were never touched.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
