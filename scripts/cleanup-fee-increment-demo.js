/**
 * Cleanup for the Fee Increment By Percentage demo round.
 *
 * The demo ran a 10% lift on Nursery / Tuition Fee and PUBLISHED it, so
 * cleanup must walk the publish backwards exactly:
 *
 *   1. the demo published base version (is_demo=1, "Demo base version"
 *      note) and the batch's published version (notes "Fee increment
 *      batch #"), each with its fee_structure_lines - v1 goes back to
 *      the pre-round state of "no versions at all";
 *   2. the fresh fee_plans the publish installed (rows carrying the
 *      removed versions' ids);
 *   3. the pre-existing Nursery plans the publish had cut short
 *      (effective_to 2026-10-26) are restored to their open-ended state
 *      (effective_to NULL, but ONLY rows still matching that exact date
 *      and the seed's own created_by stamp);
 *   4. any exclusion overrides the publish created (reason "Increment
 *      batch #");
 *   5. every batch row (items and exclusions cascade).
 *
 * Real invoices are touched nowhere - the increment never edits them.
 * The fee_plans/fee_structure_versions tables also keep their
 * attendance.admin seed rows for other classes untouched.
 *
 * Usage: node scripts/cleanup-fee-increment-demo.js   (peek with --list)
 */
const mysql = require("mysql2/promise");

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
    const [v] = await conn.query(
      `SELECT id, class_name, version_no, status, is_demo, notes FROM fee_structure_versions WHERE is_demo = 1 OR notes LIKE 'Fee increment batch %'`,
    );
    console.log("demo versions:", JSON.stringify(v));
    const [p] = await conn.query(
      `SELECT id, class_name, fee_head, amount, version_id, created_by FROM fee_plans WHERE version_id IN (SELECT id FROM fee_structure_versions WHERE is_demo = 1 OR notes LIKE 'Fee increment batch %')`,
    );
    console.log("batch plans:", JSON.stringify(p));
    const [cut] = await conn.query(
      `SELECT id, class_name, fee_head, effective_to, created_by FROM fee_plans WHERE effective_to = '2026-10-26' AND created_by = 'attendance.admin'`,
    );
    console.log("cut plans to restore:", JSON.stringify(cut));
    const [o] = await conn.query(`SELECT id, admission_no, head_name, reason FROM fee_structure_overrides WHERE reason LIKE 'Increment batch %'`);
    console.log("exclusion overrides:", JSON.stringify(o));
    const [b] = await conn.query(`SELECT id, status FROM fee_increment_batches`);
    console.log("batches:", JSON.stringify(b));
    await conn.end();
    return;
  }

  await conn.beginTransaction();

  const deleted = { versions: 0, lines: 0, batchPlans: 0, restoredPlans: 0, overrides: 0, batches: 0 };

  await conn.query(
    `DELETE o FROM fee_structure_overrides o WHERE o.reason LIKE 'Increment batch %'`,
  ).then(([r]) => (deleted.overrides += r.affectedRows || 0));

  /* the plan versions of this round (before the versions vanish) */
  const [versionIds] = await conn.query(
    `SELECT id FROM fee_structure_versions WHERE is_demo = 1 OR notes LIKE 'Fee increment batch %'`,
  );
  const ids = (versionIds || []).map((r) => r.id);
  if (ids.length) {
    await conn.query(`DELETE FROM fee_plans WHERE version_id IN (?)`, [ids]).then(([r]) => (deleted.batchPlans += r.affectedRows || 0));
    await conn.query(`DELETE FROM fee_structure_lines WHERE version_id IN (?)`, [ids]).then(([r]) => (deleted.lines += r.affectedRows || 0));
    await conn.query(`DELETE FROM fee_structure_versions WHERE id IN (?)`, [ids]).then(([r]) => (deleted.versions += r.affectedRows || 0));
  }

  /* the pre-existing seed plans the publish cut short: open them again */
  await conn.query(
    `UPDATE fee_plans SET effective_to = NULL, is_active = 1
      WHERE effective_to = '2026-10-26' AND created_by = 'attendance.admin' AND class_name = 'Nursery'`,
  ).then(([r]) => (deleted.restoredPlans += r.affectedRows || 0));

  await conn.query(`DELETE FROM fee_increment_batches`).then(([r]) => (deleted.batches += r.affectedRows || 0));

  await conn.commit();
  await conn.end();

  console.log("cleanup:", JSON.stringify(deleted));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
