/**
 * Accounts Settlement demo cleanup.
 *
 * Removes everything the browser/API verification created and restores
 * the demo invoices to their pre-module state:
 *
 *   fee_settlements + fee_settlement_lines                -> deleted
 *   fee_ledger_entries (all demo Settlement/Advance rows) -> table emptied
 *   fee_adjustments (SET-..., written by the demo)        -> deleted
 *   fee_advance_allocations, fee_payments (demo rows)     -> deleted
 *   fee_advances (ADV-2026-000013 demo advance)           -> deleted
 *   fee_invoices 32/33/34 (INV-DEMO-0001/0002/0003)       -> paid_amount 0.00 / 'Issued'
 *
 * The schema tables (fee_settlements, fee_settlement_lines) and the
 * 'Settlement' txn_type enum member stay - they are the module, not demo
 * data. Nothing else is touched: seed invoice INV-2026-0001 and the fee
 * plans are left exactly as they were.
 *
 * Usage: node scripts/cleanup-accounts-settlement-demo.js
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
    settlements: await count("SELECT COUNT(*) n FROM fee_settlements"),
    lines: await count("SELECT COUNT(*) n FROM fee_settlement_lines"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
    adjustments: await count("SELECT COUNT(*) n FROM fee_adjustments WHERE ledger_ref LIKE 'SET-%'"),
    advances: await count("SELECT COUNT(*) n FROM fee_advances"),
    allocations: await count("SELECT COUNT(*) n FROM fee_advance_allocations"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
  };

  await c.query("DELETE FROM fee_settlement_lines");
  await c.query("DELETE FROM fee_settlements");
  await c.query("DELETE FROM fee_ledger_entries");
  await c.query("DELETE FROM fee_adjustments WHERE ledger_ref LIKE 'SET-%'");
  await c.query("DELETE FROM fee_advance_allocations");
  await c.query("DELETE FROM fee_payments");
  await c.query("DELETE FROM fee_advances");
  /* the demo invoices return to their untouched state */
  await c.query("UPDATE fee_invoices SET paid_amount = 0.00, status = 'Issued' WHERE id IN (32, 33, 34)");

  const after = {
    settlements: await count("SELECT COUNT(*) n FROM fee_settlements"),
    lines: await count("SELECT COUNT(*) n FROM fee_settlement_lines"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
    adjustments: await count("SELECT COUNT(*) n FROM fee_adjustments WHERE ledger_ref LIKE 'SET-%'"),
    advances: await count("SELECT COUNT(*) n FROM fee_advances"),
    allocations: await count("SELECT COUNT(*) n FROM fee_advance_allocations"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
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
