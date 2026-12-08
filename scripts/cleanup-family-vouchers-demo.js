/**
 * Family Vouchers demo cleanup.
 *
 * Removes everything the browser/API verification created and restores
 * the demo invoices to their pre-module state:
 *
 *   fee_family_vouchers (the printed packet rows) -> deleted
 *   fee_charges (VCH-DEMO- preview charges)       -> deleted
 *   fee_invoices 32/33/34                          -> paid_amount 0.00 / 'Issued'
 *                                                   (33 was 'Paid', 34 'Voided' only for the stamp check)
 *
 * The schema table (fee_family_vouchers) stays - it is the module, not
 * demo data. Nothing else is touched: seed invoice INV-2026-0001 and the
 * fee plans are left exactly as they were, and the fee books (payments /
 * ledger / adjustments / advances) stay empty.
 *
 * Usage: node scripts/cleanup-family-vouchers-demo.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const c = await mysql.createConnection({
    host: "127.0.0.1", user: "root", password: process.env.DB_PASSWORD || "", database: "schoollms", dateStrings: true,
  });

  const count = async (sql, params = []) => {
    const [rows] = await c.query(sql, params);
    return Number(Object.values(rows[0])[0]) || 0;
  };

  const before = {
    vouchers: await count("SELECT COUNT(*) n FROM fee_family_vouchers"),
    demoCharges: await count("SELECT COUNT(*) n FROM fee_charges WHERE unique_reference LIKE 'VCH-DEMO-%'"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
  };

  await c.query("DELETE FROM fee_family_vouchers");
  await c.query("DELETE FROM fee_charges WHERE unique_reference LIKE 'VCH-DEMO-%'");
  /* the demo invoices return to their untouched state */
  await c.query("UPDATE fee_invoices SET paid_amount = 0.00, status = 'Issued' WHERE id IN (32, 33, 34)");

  const after = {
    vouchers: await count("SELECT COUNT(*) n FROM fee_family_vouchers"),
    demoCharges: await count("SELECT COUNT(*) n FROM fee_charges WHERE unique_reference LIKE 'VCH-DEMO-%'"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
  };
  const [invoices] = await c.query("SELECT id, invoice_no, total, paid_amount, status FROM fee_invoices WHERE id IN (16, 32, 33, 34)");
  const [plans] = await c.query("SELECT COUNT(*) n FROM fee_plans");

  console.log("before:", JSON.stringify(before));
  console.log("after :", JSON.stringify(after));
  invoices.forEach((r) => console.log("INV:", JSON.stringify(r)));
  console.log("fee_plans (seed, required 8):", plans[0].n);

  await c.end();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
