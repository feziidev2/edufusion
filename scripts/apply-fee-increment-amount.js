/**
 * Generate Fee Increment By Amount (PRD: accounting > generate fee
 * increment > increment by amount).
 *
 *   "Same selection > fixed increase amount* per selected head >
 *    per-student total impact preview > approve > effective-date version
 *    publish. Ek bulk selection mein amount per head hai ya per student,
 *    screen explicitly bataye. Duplicate batch application block."
 *
 * What this adds to the existing increment tables:
 *
 *   fee_increment_batches.amount_per_head  the fixed PKR amount the lift
 *                                          adds to EVERY selected head's
 *                                          line (per head, not per
 *                                          student) when the batch is an
 *                                          Amount batch (percentage stays
 *                                          0 for these).
 *   fee_increment_batches.basis            explicit 'Per Head' / 'Per
 *                                          Student' stamp so every
 *                                          reader knows what the amount
 *                                          meant.
 *
 * Duplicate application is NOT enforced by schema - it is a submit-time
 * rule in the API: a class+head already covered at that effective date,
 * or an open batch on the same lines, refuses the lift.
 *
 * Usage: node scripts/apply-fee-increment-amount.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

async function hasColumn(conn, table, column) {
  const [rows] = await conn.query("SHOW COLUMNS FROM ?? LIKE ?", [table, column]);
  return rows.length > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  if (!(await hasColumn(conn, "fee_increment_batches", "amount_per_head"))) {
    await conn.query("ALTER TABLE fee_increment_batches ADD COLUMN amount_per_head DECIMAL(12, 2) NULL AFTER percentage");
    console.log("added: fee_increment_batches.amount_per_head");
  } else {
    console.log("exists: fee_increment_batches.amount_per_head");
  }

  if (!(await hasColumn(conn, "fee_increment_batches", "basis"))) {
    await conn.query(
      "ALTER TABLE fee_increment_batches ADD COLUMN basis ENUM('Per Head', 'Per Student') NOT NULL DEFAULT 'Per Head' AFTER amount_per_head",
    );
    console.log("added: fee_increment_batches.basis (default Per Head)");
  } else {
    console.log("exists: fee_increment_batches.basis");
  }

  await conn.end();
  console.log("fee increment by amount applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
