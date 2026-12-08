/**
 * Generate Fee Decrement (PRD: accounting > generate fee decrement).
 *
 *   "Selected heads/students*, percentage ya amount*, reason*, effective
 *    date* > old/new preview > nonnegative validation > approve > future
 *    plan version update. Existing billed fee reduce karna ho to credit
 *    adjustment issue karein. Temporary decrement ka end date ho."
 *
 * What this adds to the shared fee-increment tables:
 *
 *   fee_increment_batches.direction   'Increase' / 'Decrease' so the two
 *                                     modules share one batch ledger
 *                                     without confusing their listings.
 *   fee_increment_batches.reason      the required reason line every
 *                                     decrement must carry.
 *   fee_increment_batches.duration    'Permanent' / 'Temporary'.
 *   fee_increment_batches.end_date    a temporary decrement's revert
 *                                     date; publish installs a reversion
 *                                     version from the day after, so
 *                                     rates come back on their own.
 *   fee_increment_items.admission_no  decrements are scoped per STUDENT,
 *                                     so rows can carry exactly whose
 *                                     head got cut.
 *
 * Existing billed fee is never edited here: the screen points unpaid
 * invoices out and issues credit adjustments instead (its own API action).
 *
 * Usage: node scripts/apply-fee-decrement.js   (safe to re-run)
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

  const batchColumns = [
    ["direction", "ADD COLUMN direction ENUM('Increase', 'Decrease') NOT NULL DEFAULT 'Increase' AFTER basis"],
    ["reason", "ADD COLUMN reason VARCHAR(255) NULL AFTER notes"],
    ["duration", "ADD COLUMN duration ENUM('Permanent', 'Temporary') NOT NULL DEFAULT 'Permanent' AFTER reason"],
    ["end_date", "ADD COLUMN end_date DATE NULL AFTER duration"],
  ];
  for (const [column, sql] of batchColumns) {
    if (!(await hasColumn(conn, "fee_increment_batches", column))) {
      await conn.query(`ALTER TABLE fee_increment_batches ${sql}`);
      console.log(`added: fee_increment_batches.${column}`);
    } else {
      console.log(`exists: fee_increment_batches.${column}`);
    }
  }

  if (!(await hasColumn(conn, "fee_increment_items", "admission_no"))) {
    await conn.query("ALTER TABLE fee_increment_items ADD COLUMN admission_no VARCHAR(32) NULL AFTER batch_id");
    console.log("added: fee_increment_items.admission_no");
  } else {
    console.log("exists: fee_increment_items.admission_no");
  }

  if (!(await hasColumn(conn, "fee_increment_items", "override_led"))) {
    await conn.query(
      "ALTER TABLE fee_increment_items ADD COLUMN override_led TINYINT(1) NOT NULL DEFAULT 0 AFTER admission_no",
    );
    console.log("added: fee_increment_items.override_led");
  } else {
    console.log("exists: fee_increment_items.override_led");
  }

  await conn.end();
  console.log("fee decrement applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
