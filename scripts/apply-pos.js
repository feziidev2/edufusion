/**
 * Stock & Inventory > Point of Sale schema.
 *
 *   pos_products      - catalogue with barcode, price, stock per campus
 *   pos_sales        - sale header (buyer, payment method, status)
 *   pos_sale_items   - line items (product, qty, price, discount)
 *   pos_returns      - return header linked to original sale
 *   pos_return_items - returned line items (stock restoration)
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-pos.js
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
    multipleStatements: true,
  });

  await conn.query(`
    CREATE TABLE IF NOT EXISTS pos_products (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      barcode VARCHAR(40) NOT NULL DEFAULT '',
      name VARCHAR(120) NOT NULL,
      category VARCHAR(60) NOT NULL DEFAULT '',
      unit VARCHAR(20) NOT NULL DEFAULT 'pcs',
      cost_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      selling_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      stock_qty INT NOT NULL DEFAULT 0,
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_pos_product_barcode (barcode)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS pos_sales (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      sale_no VARCHAR(24) NOT NULL DEFAULT '',
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      cashier VARCHAR(120) NOT NULL DEFAULT '',
      buyer_type ENUM('Student','Staff','External') NOT NULL DEFAULT 'External',
      buyer_id VARCHAR(40) NOT NULL DEFAULT '',
      buyer_name VARCHAR(160) NOT NULL DEFAULT '',
      subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      discount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      payment_method ENUM('Cash','Card','Bank Transfer','Mobile Wallet','Credit') NOT NULL DEFAULT 'Cash',
      payment_reference VARCHAR(80) NOT NULL DEFAULT '',
      status ENUM('Completed','Credit','Returned','Partial Return') NOT NULL DEFAULT 'Completed',
      credit_approved_by VARCHAR(120) NULL,
      ledger_invoice_id BIGINT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_pos_sale_no (sale_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS pos_sale_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      sale_id BIGINT UNSIGNED NOT NULL,
      product_id BIGINT UNSIGNED NOT NULL,
      product_name VARCHAR(120) NOT NULL DEFAULT '',
      barcode VARCHAR(40) NOT NULL DEFAULT '',
      qty INT NOT NULL DEFAULT 1,
      unit_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      discount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      line_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      KEY idx_pos_sale_item_sale (sale_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS pos_returns (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      return_no VARCHAR(24) NOT NULL DEFAULT '',
      sale_id BIGINT UNSIGNED NOT NULL,
      reason VARCHAR(255) NOT NULL DEFAULT '',
      refund_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      refund_method ENUM('Cash','Card','Bank Transfer','Mobile Wallet','Credit Reversal') NOT NULL DEFAULT 'Cash',
      refund_reference VARCHAR(80) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_pos_return_no (return_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS pos_return_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      return_id BIGINT UNSIGNED NOT NULL,
      sale_item_id BIGINT UNSIGNED NOT NULL,
      product_id BIGINT UNSIGNED NOT NULL,
      qty INT NOT NULL DEFAULT 1,
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      KEY idx_pos_return_item_return (return_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  /* seed products */
  const products = [
    ["8901234567890", "School Uniform (Shirt)", "Uniform", "pcs", 400, 650, 50, "Main Campus"],
    ["8901234567891", "School Uniform (Pants)", "Uniform", "pcs", 450, 700, 40, "Main Campus"],
    ["8901234567892", "Notebook A4 (200 pages)", "Stationery", "pcs", 80, 150, 200, "Main Campus"],
    ["8901234567893", "Pen (Blue)", "Stationery", "pcs", 10, 25, 500, "Main Campus"],
    ["8901234567894", "Pencil (HB)", "Stationery", "pcs", 5, 15, 300, "Main Campus"],
    ["8901234567895", "Water Bottle (500ml)", "Accessories", "pcs", 120, 250, 60, "Main Campus"],
    ["8901234567896", "School Bag", "Accessories", "pcs", 800, 1500, 20, "Main Campus"],
    ["8901234567897", "Lunch Box", "Accessories", "pcs", 200, 400, 30, "Main Campus"],
  ];
  for (const p of products) {
    await conn.query(
      `INSERT INTO pos_products (barcode, name, category, unit, cost_price, selling_price, stock_qty, campus)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      p,
    );
  }

  const [t] = await conn.query("SHOW TABLES");
  const names = t.map((r) => Object.values(r)[0]).filter((n) => /^pos/.test(n));
  names.forEach((n) => console.log("exists:", n));
  await conn.end();
  console.log("pos applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
