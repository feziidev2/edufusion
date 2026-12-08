/**
 * Stock & Inventory > Manage Sales Record schema.
 *
 * Paid sales are NEVER deleted. A void (admin only, reason required)
 * is recorded as a first-class document linked to the original sale:
 *
 *   pos_voids          - the reversal record: void_no, original_sale_id,
 *                        reason, refund method/reference, reversed totals,
 *                        actor, timestamp
 *   pos_sales          <- VOID status + void columns for the link back
 *
 * void = restore un-returned stock via Receive movements, mark linked
 * credit invoice Void (only if unpaid), original marked 'Void'.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-manage-sales-record.js
 */
const mysql = require("mysql2/promise");

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, column],
  );
  return Number(rows[0].n) > 0;
}

async function tableExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
  });

  if (!(await tableExists(conn, "pos_voids"))) {
    await conn.query(`
      CREATE TABLE pos_voids (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        void_no VARCHAR(24) NOT NULL,
        original_sale_id BIGINT UNSIGNED NOT NULL,
        sale_no VARCHAR(24) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
        reason VARCHAR(255) NOT NULL DEFAULT '',
        refund_method ENUM('Cash','Card','Bank Transfer','Mobile Wallet','Credit Reversal') NOT NULL DEFAULT 'Cash',
        refund_reference VARCHAR(80) NOT NULL DEFAULT '',
        reversed_subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        reversed_discount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        reversed_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        stock_restored_qty INT NOT NULL DEFAULT 0,
        voided_by VARCHAR(120) NOT NULL DEFAULT '',
        voided_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_pos_void_no (void_no),
        KEY idx_pos_void_sale (original_sale_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("pos_voids created");
  }

  /* widen the sale status enum to include Void (preserves current definition) */
  await conn.query(
    "ALTER TABLE pos_sales MODIFY COLUMN status ENUM('Completed','Credit','Returned','Partial Return','Void') NOT NULL DEFAULT 'Completed'",
  );
  console.log("pos_sales.status is now Completed/Credit/Returned/Partial Return/Void");

  if (!(await columnExists(conn, "pos_sales", "void_reason"))) {
    await conn.query("ALTER TABLE pos_sales ADD COLUMN void_reason VARCHAR(255) NOT NULL DEFAULT ''");
    console.log("pos_sales.void_reason added");
  }
  if (!(await columnExists(conn, "pos_sales", "voided_by"))) {
    await conn.query("ALTER TABLE pos_sales ADD COLUMN voided_by VARCHAR(120) NULL");
    console.log("pos_sales.voided_by added");
  }
  if (!(await columnExists(conn, "pos_sales", "voided_at"))) {
    await conn.query("ALTER TABLE pos_sales ADD COLUMN voided_at DATETIME NULL");
    console.log("pos_sales.voided_at added");
  }

  const [t] = await conn.query("SHOW TABLES");
  t.map((r) => Object.values(r)[0])
    .filter((n) => /^pos_void/i.test(String(n)))
    .forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("manage sales record applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
