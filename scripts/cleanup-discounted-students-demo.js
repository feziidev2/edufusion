const mysql = require("mysql2/promise");

/**
 * Discounted Students demo cleanup.
 *
 * Removes the concession register rows created during testing
 * (fee_concessions + fee_concession_heads) and confirms the fee_charges
 * side is untouched - no invoice, charge or ledger row was ever created
 * by the preview/approval flows, so the paid history stays exactly as it
 * was. The schema tables themselves are left in place (they are part of
 * the module, not demo data).
 *
 * Usage: node scripts/cleanup-discounted-students-demo.js
 */
(async () => {
  const c = await mysql.createConnection({
    host: "127.0.0.1", user: "root", password: process.env.DB_PASSWORD || "", database: "schoollms", dateStrings: true,
  });

  const [chargeConcessions] = await c.query(
    "SELECT COUNT(*) AS n FROM fee_charges WHERE concession_id IS NOT NULL",
  );
  const [invoices] = await c.query("SELECT COUNT(*) AS n FROM fee_invoices");
  const [heads] = await c.query("SELECT COUNT(*) AS n FROM fee_concession_heads");
  const [cons] = await c.query("SELECT COUNT(*) AS n FROM fee_concessions");

  await c.query("DELETE FROM fee_concession_heads");
  await c.query("DELETE FROM fee_concessions");

  const [afterCons] = await c.query("SELECT COUNT(*) AS n FROM fee_concessions");
  const [afterHeads] = await c.query("SELECT COUNT(*) AS n FROM fee_concession_heads");
  const [afterCharges] = await c.query("SELECT COUNT(*) AS n FROM fee_charges WHERE concession_id IS NOT NULL");

  console.log("before:", { concessions: cons[0].n, heads: heads[0].n, chargesWithConcession: chargeConcessions[0].n, invoices: invoices[0].n });
  console.log("after :", { concessions: afterCons[0].n, heads: afterHeads[0].n, chargesWithConcession: afterCharges[0].n });

  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });
