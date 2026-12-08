/**
 * Removes the fee-structure test artifacts.
 *
 * Usage: node scripts/cleanup-fee-structure-demo.js
 *
 * It deletes the demo fee-structure versions and their lines, the
 * assignments on them, the overrides raised for the run, and the fee
 * plans installed by publishing - then puts the seeded Nursery plans
 * back exactly as they were. The user's invoices are never touched.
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

  const [versions] = await conn.query(
    "SELECT id, class_name, version_no FROM fee_structure_versions WHERE notes LIKE 'Rate revision for 2027%' OR notes LIKE '%draft delete test%'",
  );
  for (const version of versions) {
    await conn.query("DELETE FROM fee_structure_assignments WHERE version_id = ?", [version.id]);
    await conn.query("DELETE FROM fee_plans WHERE version_id = ?", [version.id]);
    await conn.query("DELETE FROM fee_structure_lines WHERE version_id = ?", [version.id]);
    await conn.query("DELETE FROM fee_structure_versions WHERE id = ?", [version.id]);
    console.log(`removed version: ${version.class_name} v${version.version_no}`);
  }

  // the override raised for the run
  await conn.query("DELETE FROM fee_structure_overrides WHERE reason LIKE '%sibling discount%'");
  console.log("removed test override(s)");

  // the former installation closes older plans a day before the version's
  // window; put the seeded, open plans back
  await conn.query(
    "UPDATE fee_plans SET effective_to = NULL, is_active = 1 WHERE version_id IS NULL AND class_name IN ('Nursery', 'Grade 5', 'Grade 6', 'Grade 7')",
  );
  console.log("seeded plans reopened");

  const [left] = await conn.query("SELECT COUNT(*) AS n FROM fee_structure_versions");
  console.log(`fee structure versions left: ${left[0].n}`);
  await conn.end();
  console.log("fee-structure demo data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
