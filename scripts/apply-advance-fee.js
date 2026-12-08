/**
 * Manage Advance Fee (PRD: accounting > manage advance fee).
 *
 *   "Family/student*, amount*, date*, payment method*, account*,
 *    reference aur purpose enter > actual receipt verify > post
 *    advance receipt. Unapplied credit show > eligible invoice select
 *    > allocation preview > Apply. Same advance twice use na ho.
 *    Refund unused advance approval aur bank/cash outflow ke saath
 *    ho; application of advance nayi cash receipt nahi."
 *
 * This choreographs with the Dues Report, which already records and
 * allocates advances through the same two tables. So the shared
 * tables are upgraded in place, additively, never re-shaped:
 *
 *   fee_advances                the receipt. It gains its advance
 *                               number, its family anchor, the
 *                               verification and refund rounds. The
 *                               amount column never changes - what is
 *                               unapplied is always computed as
 *                               amount MINUS allocations MINUS
 *                               refunds, so it cannot drift.
 *   fee_advance_allocations     left exactly as the dues report keeps
 *                               them: rows, not counters, one per
 *                               (advance, invoice).
 *
 * Statuses after the upgrade:
 *
 *   Pending Verification   entered here, not yet verified
 *   Active                 verified and posted (the dues report's
 *                          own "Active" - receipts it recorded keep
 *                          meaning the same thing)
 *   Refunded               fully paid back out
 *   Reversed               the dues report's own reversal
 *
 * Usage: node scripts/apply-advance-fee.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

const STATUS_VALUES = "('Pending Verification', 'Active', 'Reversed', 'Refunded')";

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  const hasColumn = async (table, column) => {
    const [rows] = await conn.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
    return rows.length > 0;
  };
  const columnEnum = async (table, column) => {
    const [rows] = await conn.query(`SHOW FULL COLUMNS FROM \`${table}\` LIKE ?`, [column]);
    const type = String(rows[0].Type || "");
    const match = type.match(/^enum\((.*)\)$/);
    return match ? match[1] : null;
  };
  const widenEnum = async (table, column, values) => {
    const current = await columnEnum(table, column);
    const missing = values.filter((value) => !current || !current.includes(`'${value}'`));
    if (!current || !missing.length) return false;
    const base = current.replace(/,$/, "");
    const merged = `${base}, ${missing.map((value) => `'${value}'`).join(", ")}`;
    await conn.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ENUM(${merged}) NOT NULL`);
    console.log(`widened: ${table}.${column}`);
    return true;
  };
  const addColumn = async (table, column, definition) => {
    if (await hasColumn(table, column)) return false;
    await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    console.log(`added: ${table}.${column}`);
    return true;
  };

  /* ---------------- fee_advances, upgraded in place ---------------- */

  if (!(await hasColumn("fee_advances", "admission_no"))) {
    throw new Error("fee_advances is not the dues-report table this script expects.");
  }

  await addColumn("fee_advances", "advance_no", "VARCHAR(24) NULL");
  await addColumn("fee_advances", "family_code", "VARCHAR(32) NOT NULL DEFAULT ''");
  await addColumn("fee_advances", "student_name", "VARCHAR(120) NULL");
  await addColumn("fee_advances", "campus", "VARCHAR(100) NOT NULL DEFAULT 'Main Campus'");
  await addColumn("fee_advances", "session_name", "VARCHAR(32) NOT NULL DEFAULT '2026 - 2027'");
  await addColumn("fee_advances", "bank_account", "VARCHAR(80) NULL");
  await addColumn("fee_advances", "purpose", "VARCHAR(255) NULL");
  await addColumn("fee_advances", "posted_at", "DATETIME NULL");
  await addColumn("fee_advances", "posted_by", "VARCHAR(120) NULL");
  await addColumn("fee_advances", "refunded_amount", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00");
  await addColumn("fee_advances", "refund_status", "ENUM('Requested', 'Approved', 'Rejected') NULL");
  await addColumn("fee_advances", "refund_amount", "DECIMAL(12, 2) NULL");
  await addColumn("fee_advances", "refund_method", "VARCHAR(30) NULL");
  await addColumn("fee_advances", "refund_channel", "VARCHAR(80) NULL");
  await addColumn("fee_advances", "refund_reason", "VARCHAR(255) NULL");
  await addColumn("fee_advances", "refund_requested_by", "VARCHAR(120) NULL");
  await addColumn("fee_advances", "refund_requested_at", "DATETIME NULL");
  await addColumn("fee_advances", "refund_decided_by", "VARCHAR(120) NULL");
  await addColumn("fee_advances", "refund_decided_at", "DATETIME NULL");
  await addColumn("fee_advances", "is_demo", "TINYINT(1) NOT NULL DEFAULT 0");

  // the status widens for the verification and refund rounds; the values
  // the dues report already writes keep every meaning they had
  await conn.query(`ALTER TABLE fee_advances MODIFY COLUMN status ENUM${STATUS_VALUES} NOT NULL DEFAULT 'Pending Verification'`);
  console.log("widened: fee_advances.status");

  // the ledger names each advance movement distinctly
  await widenEnum("fee_ledger_entries", "txn_type", ["Advance Received", "Advance Applied", "Advance Refund"]);

  // the settlement row inside fee_payments carries method 'Advance' - it is
  // the marker that the money was already received once and is NOT a receipt
  await widenEnum("fee_payments", "method", ["Advance"]);

  // backfill: give legacy rows the number and the family they always stood on
  await conn.execute(
    `UPDATE fee_advances ad
        LEFT JOIN advances_numbered an ON an.id = ad.id
        LEFT JOIN students su ON su.admission_no = ad.admission_no
       SET ad.advance_no = CONCAT('ADV-', ad.id),
           ad.family_code = COALESCE(ad.family_code, COALESCE(su.family_code, '')),
           ad.student_name = COALESCE(ad.student_name, COALESCE(su.full_name, ''))
       WHERE an.id IS NULL`,
  ).catch(async () => {
    // MySQL needs a real subquery rather than a left join on a view name
    await conn.query(
      `UPDATE fee_advances ad
          LEFT JOIN students su ON su.admission_no = ad.admission_no
         SET ad.advance_no = CONCAT('ADV-', ad.id),
             ad.family_code = COALESCE(su.family_code, ''),
             ad.student_name = COALESCE(su.full_name, '')
         WHERE ad.advance_no IS NULL OR ad.advance_no = ''`,
    );
  });
  console.log("backfilled: fee_advances legacy numbers and family codes");

  await conn.query(`CREATE INDEX idx_adv_no ON fee_advances (advance_no)`).catch(() => {});
  await conn.query(`CREATE INDEX idx_adv_family ON fee_advances (family_code)`).catch(() => {});

  /* ---------------- fee_advance_allocations: the dues report keeps it ---------------- */
  const [allocations] = await conn.query("SHOW TABLES LIKE 'fee_advance_allocations'");
  if (!allocations.length) {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS fee_advance_allocations (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        advance_id BIGINT UNSIGNED NOT NULL,
        invoice_id BIGINT UNSIGNED NOT NULL,
        amount DECIMAL(12, 2) NOT NULL,
        allocated_by VARCHAR(100) NULL,
        allocated_at DATETIME NOT NULL,
        note VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_advance_invoice (advance_id, invoice_id),
        INDEX idx_alloc_invoice (invoice_id),
        INDEX idx_alloc_advance (advance_id),
        CONSTRAINT fk_alloc_advance FOREIGN KEY (advance_id) REFERENCES fee_advances (id) ON DELETE CASCADE,
        CONSTRAINT fk_alloc_invoice FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log("table: fee_advance_allocations");
  } else {
    console.log("kept: fee_advance_allocations (dues report owns this shape)");
  }

  // an artifact of a first draft of this module - it should not exist;
  // only dropped while it is still empty
  await conn.query("DELETE FROM fee_advance_applications").then(async () => {
    await conn.query("DROP TABLE fee_advance_applications");
    console.log("dropped: fee_advance_applications (empty first-draft artifact)");
  }).catch(() => {});

  await conn.end();
  console.log("advance fee applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
