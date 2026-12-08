/**
 * Stock & Inventory > Products & Stock schema.
 *
 * Adds to the POS inventory the fields the PRD requires and the
 * movement ledger that makes stock changes auditable:
 *
 *   pos_products          <- reorder_level, supplier columns
 *   pos_stock_levels      - per (product, store) quantity, the canonical
 *                           stock book; pos_products.stock_qty stays the
 *                           home-campus mirror used by the POS row lock
 *   pos_stock_movements   - append-only ledger: Opening / Receive /
 *                           Issue / Transfer / Adjustment with date,
 *                           reason, reference, actor
 *
 * Seeded products get a demo Opening movement so the register shows
 * history; the level rows are the real canonical stock.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-products-stock.js
 */
const mysql = require("mysql2/promise");

async function tableExists(conn, name) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, column],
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

  /* product fields required by the PRD */
  if (!(await columnExists(conn, "pos_products", "reorder_level"))) {
    await conn.query("ALTER TABLE pos_products ADD COLUMN reorder_level INT NOT NULL DEFAULT 0");
    console.log("pos_products.reorder_level added");
  }
  if (!(await columnExists(conn, "pos_products", "supplier"))) {
    await conn.query("ALTER TABLE pos_products ADD COLUMN supplier VARCHAR(120) NOT NULL DEFAULT ''");
    console.log("pos_products.supplier added");
  }

  /* per (product, store) stock book */
  if (!(await tableExists(conn, "pos_stock_levels"))) {
    await conn.query(`
      CREATE TABLE pos_stock_levels (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        product_id BIGINT UNSIGNED NOT NULL,
        store VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
        qty INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_pos_level_product_store (product_id, store),
        KEY idx_pos_level_store (store)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("pos_stock_levels created");
  }

  /* seeded products enter the stock book at their current quantity */
  await conn.query(`
    INSERT IGNORE INTO pos_stock_levels (product_id, store, qty)
      SELECT id, campus, stock_qty FROM pos_products
  `);

  /* demo Opening movements for the seeded products, so the ledger is readable */
  const [existing] = await conn.query("SELECT COUNT(*) n FROM pos_stock_movements");
  if (Number(existing[0].n) === 0) {
    const [products] = await conn.query("SELECT id, name, barcode, cost_price, stock_qty, campus FROM pos_products ORDER BY id");
    let seq = 1;
    for (const p of products) {
      await conn.query(
        `INSERT INTO pos_stock_movements
           (movement_no, product_id, product_name, barcode, movement_type, signed_qty, store_from, store_to, unit_cost, movement_date, reason, reference, created_by, is_demo)
         VALUES (?, ?, ?, ?, 'Opening', ?, '', ?, ?, CURDATE(), 'Initial stock on record', 'SEED', 'system', 1)`,
        [`MV-2026-${String(seq++).padStart(6, "0")}`, p.id, p.name, p.barcode, p.stock_qty, p.campus, p.cost_price],
      );
    }
    console.log("opening movements seeded:", products.length);
  }

  const [t] = await conn.query("SHOW TABLES");
  t.map((r) => Object.values(r)[0])
    .filter((n) => /^pos_stock/i.test(String(n)))
    .forEach((n) => console.log("exists:", n));
  const [lvl] = await conn.query("SELECT COUNT(*) n FROM pos_stock_levels");
  console.log("levels:", lvl[0].n);
  const [mv] = await conn.query("SELECT COUNT(*) n FROM pos_stock_movements");
  console.log("movements:", mv[0].n);
  await conn.end();
  console.log("products & stock applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
