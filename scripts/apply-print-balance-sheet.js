/**
 * Print Balance Sheet (PRD: accounting > print balance sheet).
 *
 * The menu name stays "Print Balance Sheet", but the screen is the
 * STUDENT/FAMILY BALANCE STATEMENT mode:
 *
 *   entity (student/family), cutoff/date range
 *     > opening balance, charges, adjustments, payments, advances
 *     > closing balance > preview/print with a statement number.
 *
 * What this installs:
 *
 *   balance_statements   one row per PRINTED statement: the finalized
 *                        statement number, the entity and period, the five
 *                        figures and the closing balance, plus who printed
 *                        it and when. The number only becomes real when a
 *                        statement is actually printed - previews show the
 *                        next number in sequence but write nothing.
 *
 * This is deliberately NOT the school's statutory balance sheet: statements
 * of account for students and families come from the fee ledger that already
 * exists, while a school-level Assets/Liabilities/Equity statement needs a
 * complete general ledger (chart of accounts + journals + period close) and
 * stays gated on the screen until that is configured.
 *
 * Usage: node scripts/apply-print-balance-sheet.js   (safe to re-run)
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

  await conn.query(`
    CREATE TABLE IF NOT EXISTS balance_statements (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      statement_no VARCHAR(32) NOT NULL,
      entity_type ENUM('Family', 'Student') NOT NULL,
      entity_ref VARCHAR(32) NOT NULL,
      entity_name VARCHAR(160) NULL,
      campus VARCHAR(100) NULL,
      from_date DATE NULL,
      to_date DATE NOT NULL,
      opening DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      charges DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      adjustments DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      payments DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      advances_applied DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      closing DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      printed_by VARCHAR(120) NULL,
      printed_at DATETIME NULL,
      reprint_count INT UNSIGNED NOT NULL DEFAULT 0,
      last_reprinted_at DATETIME NULL,
      last_reprinted_by VARCHAR(120) NULL,
      snapshot_json JSON NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_balance_statement_no (statement_no),
      KEY idx_bs_entity (entity_type, entity_ref),
      KEY idx_bs_printed (printed_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const [columns] = await conn.query("SHOW COLUMNS FROM balance_statements");
  const existing = new Set(columns.map((column) => column.Field));
  const archiveColumns = {
    reprint_count: "INT UNSIGNED NOT NULL DEFAULT 0",
    last_reprinted_at: "DATETIME NULL",
    last_reprinted_by: "VARCHAR(120) NULL",
    snapshot_json: "JSON NULL",
  };
  const missing = Object.entries(archiveColumns)
    .filter(([name]) => !existing.has(name))
    .map(([name, definition]) => `ADD COLUMN ${name} ${definition}`);
  if (missing.length) await conn.query(`ALTER TABLE balance_statements ${missing.join(", ")}`);
  console.log("table: balance_statements");

  await conn.end();
  console.log("print balance sheet applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
