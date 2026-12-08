/**
 * Cleanup for the Generate Fee Decrement demo round. Restores the DB to the
 * pre-round state:
 *
 *   - fee_structure_versions: the demo base version (is_demo = 1) and every
 *     version written by a decrement batch (notes LIKE 'Fee decrement batch %')
 *     go away with their fee_structure_lines.
 *   - fee_plans: all plan rows installed by the round (version_id pointing at
 *     the deleted versions, or installed by 'Admin User'); the 8 original
 *     attendance.admin seed plans reopen (effective_to NULL, is_active 1).
 *   - fee_structure_overrides: per-student overrides raised by the batches.
 *   - fee_adjustments: the issued credit adjustments (ledger_ref DEC-BATCH-%).
 *   - fee_increment_batches / items: every Decrease-direction batch.
 *   - the temporary demo student EF-2026-DEMO1.
 *
 * Usage: node scripts/cleanup-fee-increment-decrement-demo.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
  });

  const [versionRows] = await conn.query(
    "SELECT id FROM fee_structure_versions WHERE is_demo = 1 OR notes LIKE 'Fee decrement batch %'",
  );
  const versionIds = versionRows.map((r) => r.id);
  console.log("demo/decrement versions to delete:", versionIds.length);

  if (versionIds.length) {
    const [lines] = await conn.query("DELETE FROM fee_structure_lines WHERE version_id IN (?)", [versionIds]);
    console.log("deleted version lines:", lines.affectedRows);
  }
  // plan rows installed by the round: linked to the versions, or any Nursery
  // plan written by 'Admin User' (the round's install actor)
  const [plansA] = await conn.query(
    versionIds.length
      ? "DELETE FROM fee_plans WHERE version_id IN (?)"
      : "DELETE FROM fee_plans WHERE id = 0",
    [versionIds.length ? versionIds : [0]],
  );
  console.log("deleted version-linked plans:", plansA.affectedRows);
  const [plansB] = await conn.query("DELETE FROM fee_plans WHERE created_by = 'Admin User'");
  console.log("deleted Admin User plans:", plansB.affectedRows);
  const [versions] = await conn.query(
    "DELETE FROM fee_structure_versions WHERE is_demo = 1 OR notes LIKE 'Fee decrement batch %'",
  );
  console.log("deleted versions:", versions.affectedRows);

  const [overrides] = await conn.query(
    "DELETE FROM fee_structure_overrides WHERE reason LIKE 'Fee decrement batch %'",
  );
  console.log("deleted overrides:", overrides.affectedRows);

  const [credits] = await conn.query(
    "DELETE FROM fee_adjustments WHERE ledger_ref LIKE 'DEC-BATCH-%'",
  );
  console.log("deleted credit adjustments:", credits.affectedRows);

  const [batches] = await conn.query(
    "DELETE FROM fee_increment_batches WHERE direction = 'Decrease'",
  );
  console.log("deleted decrement batches:", batches.affectedRows);
  const [orphanItems] = await conn.query(
    "DELETE i FROM fee_increment_items i LEFT JOIN fee_increment_batches b ON b.id = i.batch_id WHERE b.id IS NULL",
  );
  console.log("deleted orphan batch items:", orphanItems.affectedRows);

  const [student] = await conn.query("DELETE FROM students WHERE admission_no = 'EF-2026-DEMO1'");
  console.log("deleted demo student:", student.affectedRows);

  // restore the original attendance.admin seed plans, fully open-ended
  const [restored] = await conn.query(
    `UPDATE fee_plans
        SET effective_to = NULL, is_active = 1
      WHERE created_by = 'attendance.admin'
        AND effective_to IS NOT NULL
        AND effective_to < '2026-11-01'`,
  );
  console.log("reopened seed plans:", restored.affectedRows);

  /* ---------------- final report ---------------- */
  const [vLeft] = await conn.query("SELECT COUNT(*) n FROM fee_structure_versions");
  const [bLeft] = await conn.query("SELECT direction, status, COUNT(*) n FROM fee_increment_batches GROUP BY direction, status");
  const [oLeft] = await conn.query("SELECT COUNT(*) n FROM fee_structure_overrides");
  const [aLeft] = await conn.query("SELECT COUNT(*) n FROM fee_adjustments WHERE ledger_ref LIKE 'DEC-BATCH-%'");
  const [seedPlans] = await conn.query(
    "SELECT id, class_name, fee_head, amount, effective_from, effective_to, is_active, created_by FROM fee_plans ORDER BY id",
  );
  console.log("versions left:", vLeft[0].n);
  console.log("batches left:", JSON.stringify(bLeft));
  console.log("overrides left:", oLeft[0].n);
  console.log("decrement credits left:", aLeft[0].n);
  console.log("seed plans:");
  seedPlans.forEach((p) => console.log(JSON.stringify(p)));

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
