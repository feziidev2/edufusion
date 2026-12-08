/**
 * Family Fee Calculator (PRD: accounting > family fee calculator) - demo cleanup.
 *
 *   Removes the discount rules this module's browser test created:
 *
 *     - "Sibling discount 2027"  approved, effective 2026-11-01
 *     - "Two sibling special"    pending, created to prove the rule
 *                                that a family discount is taken once
 *
 *   Everything here is scoped to the rule names above; the user's real
 *   invoices, ledger entries, payments and fee plans are only read, so
 *   the run can prove they were never touched. Safe to re-run.
 *
 * Usage: node scripts/cleanup-family-discount-demo.js
 */
const mysql = require("mysql2/promise");

const DEMO_RULE_NAMES = ["Sibling discount 2027", "Two sibling special"];

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  /* what stands before, only read */
  const count = async (sql, params = []) => {
    const [rows] = await conn.query(sql, params);
    return Number(rows[0].n) || 0;
  };
  const before = {
    rules: await count("SELECT COUNT(*) n FROM fee_family_discount_rules"),
    heads: await count("SELECT COUNT(*) n FROM fee_family_discount_heads"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
    realInvoices: await count("SELECT COUNT(*) n FROM fee_invoices WHERE is_demo = 0"),
    plans: await count("SELECT COUNT(*) n FROM fee_plans"),
  };
  console.log("before:", JSON.stringify(before));

  /* the eligible heads go first, then the rules, both by demo name */
  let removed = 0;
  for (const name of DEMO_RULE_NAMES) {
    const [rules] = await conn.query(
      "SELECT id, rule_name, status FROM fee_family_discount_rules WHERE rule_name = ?",
      [name],
    );
    for (const rule of rules) {
      await conn.query("DELETE FROM fee_family_discount_heads WHERE rule_id = ?", [rule.id]);
      const [result] = await conn.query("DELETE FROM fee_family_discount_rules WHERE id = ?", [rule.id]);
      removed += Number(result.affectedRows) || 0;
      console.log(`removed rule #${rule.id} "${rule.rule_name}" (${rule.status}) with its heads`);
    }
  }
  if (!removed) console.log("nothing to remove - the demo rules were already cleaned");

  const after = {
    rules: await count("SELECT COUNT(*) n FROM fee_family_discount_rules"),
    heads: await count("SELECT COUNT(*) n FROM fee_family_discount_heads"),
    ledger: await count("SELECT COUNT(*) n FROM fee_ledger_entries"),
    payments: await count("SELECT COUNT(*) n FROM fee_payments"),
    realInvoices: await count("SELECT COUNT(*) n FROM fee_invoices WHERE is_demo = 0"),
    plans: await count("SELECT COUNT(*) n FROM fee_plans"),
  };
  console.log("after: ", JSON.stringify(after));

  await conn.end();

  const untouched =
    after.ledger === before.ledger &&
    after.payments === before.payments &&
    after.realInvoices === before.realInvoices &&
    after.plans === before.plans;
  console.log(untouched ? "ledger, payments, invoices and plans untouched." : "WARNING: billing data changed - investigate.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
