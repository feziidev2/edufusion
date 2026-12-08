/**
 * Cleanup for the Deleted Fees demo round.
 *
 * Removes every trace of the demo dead fees seeded through
 * scripts/tmp-seed-deleted-fees-demo.js and the actions taken on them
 * during the browser test (one restore, one replacement draft):
 *
 *   1. the four demo invoices (INV-DEMO-DF1..4) and the replacement draft
 *      raised from the voided demo (notes "Replacement draft for voided
 *      INV-DEMO-DF3..."), each with its fee_charges, fee_payments
 *      (PAY-DF-DEMO-* refs) and fee_invoice_items;
 *   2. the credit adjustment ADJ-DF-DEMO-0001;
 *   3. every fee_deleted_fee_actions row whose invoice_no is a demo number
 *      or whose result was the replacement draft.
 *
 * Real invoices (e.g. INV-2026-0001) are matched by exact demo numbers only
 * and touched nowhere; the schema columns and the audit table stay.
 *
 * Usage: node scripts/cleanup-deleted-fees-demo.js   (peek with --list)
 */
const mysql = require("mysql2/promise");

const DEMO_INVOICE_NOS = ["INV-DEMO-DF1", "INV-DEMO-DF2", "INV-DEMO-DF3", "INV-DEMO-DF4"];
const ADJUSTMENT_NO = "ADJ-DF-DEMO-0001";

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
    const [inv] = await conn.query(
      `SELECT id, invoice_no, status, is_demo FROM fee_invoices WHERE invoice_no IN (?) OR notes LIKE 'Replacement draft for voided INV-DEMO-%'`,
      [DEMO_INVOICE_NOS],
    );
    console.log("demo invoices:", JSON.stringify(inv));
    const [adj] = await conn.query(`SELECT id, adjustment_no, status FROM fee_adjustments WHERE adjustment_no = ?`, [ADJUSTMENT_NO]);
    console.log("adjustments:", JSON.stringify(adj));
    const [act] = await conn.query(
      `SELECT id, invoice_no, action, result_invoice_no FROM fee_deleted_fee_actions WHERE invoice_no IN (?) OR result_invoice_no IN (SELECT invoice_no FROM fee_invoices WHERE notes LIKE 'Replacement draft for voided INV-DEMO-%')`,
      [DEMO_INVOICE_NOS],
    );
    console.log("actions:", JSON.stringify(act));
    await conn.end();
    return;
  }

  await conn.beginTransaction();

  /* every invoice of this round: the four seeded dead fees + any replacement drafts raised from them */
  const [target] = await conn.query(
    `SELECT id, invoice_no FROM fee_invoices WHERE invoice_no IN (?) OR notes LIKE 'Replacement draft for voided INV-DEMO-%'`,
    [DEMO_INVOICE_NOS],
  );
  const targetIds = (target || []).map((r) => r.id);

  const deleted = { invoices: 0, charges: 0, payments: 0, items: 0, adjustments: 0, actions: 0 };

  if (targetIds.length) {
    const [c1] = await conn.query(
      `DELETE FROM fee_payments WHERE invoice_id IN (?) OR reference LIKE 'PAY-DF-DEMO-%'`,
      [targetIds],
    );
    deleted.payments += c1.affectedRows || 0;
    const [c2] = await conn.query(`DELETE FROM fee_invoice_items WHERE invoice_id IN (?)`, [targetIds]).catch(() => [0]);
    deleted.items += (c2 && c2.affectedRows) || 0;
    const [c3] = await conn.query(`DELETE FROM fee_charges WHERE invoice_id IN (?)`, [targetIds]);
    deleted.charges += c3.affectedRows || 0;
    const [c4] = await conn.query(`DELETE FROM fee_invoices WHERE id IN (?)`, [targetIds]);
    deleted.invoices += c4.affectedRows || 0;
  }

  const [a1] = await conn.query(`DELETE FROM fee_adjustments WHERE adjustment_no = ?`, [ADJUSTMENT_NO]);
  const [a2] = await conn.query(`DELETE FROM fee_adjustments WHERE reason LIKE 'Demo credit correcting the voided invoice.%'`);
  deleted.adjustments += (a1.affectedRows || 0) + (a2.affectedRows || 0);

  const [ac] = await conn.query(
    `DELETE FROM fee_deleted_fee_actions
      WHERE invoice_no IN (?)
         OR reason LIKE 'Demo %'
         OR result_invoice_no IN (SELECT invoice_no FROM (SELECT invoice_no FROM fee_invoices WHERE notes LIKE 'Replacement draft for voided INV-DEMO-%') t)`,
    [DEMO_INVOICE_NOS],
  );
  deleted.actions += ac.affectedRows || 0;

  /* safety net: any action row still pointing at an invoice number that no longer exists */
  const [stray] = await conn.query(`
    DELETE act FROM fee_deleted_fee_actions act
     LEFT JOIN fee_invoices inv ON inv.invoice_no = act.invoice_no
     WHERE inv.id IS NULL AND (act.reason LIKE 'Demo %' OR act.is_demo = 1)
  `);
  deleted.actions += stray.affectedRows || 0;

  await conn.commit();
  await conn.end();

  console.log("deleted:", JSON.stringify(deleted));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
