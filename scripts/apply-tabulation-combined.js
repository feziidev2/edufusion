/**
 * Test Management > Tabulation Sheet (For Combined Result) schema.
 *
 *   "Combined scheme choose > weighted tests ka combined %, grade aur
 *    result preview > missing tests treatment scheme ke rule se >
 *    internal export/print. Draft clearly Draft; official approval
 *    ke baad (rows frozen)."
 *
 * Tables:
 *   combined_tabulation_sheets - one sheet per generation; per-scheme
 *                       sheet frozen into `data_snapshot` at approval
 *                       (Official stays stable). Draft recomputes.
 *   combined_tabulation_events - audit trail (this module is tied to
 *                       a scheme, not a test -> own events table).
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-tabulation-combined.js
 */
const mysql = require("mysql2/promise");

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

  if (!(await tableExists(conn, "combined_tabulation_sheets"))) {
    await conn.query(`
      CREATE TABLE combined_tabulation_sheets (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sheet_no VARCHAR(24) NOT NULL,
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_no VARCHAR(24) NOT NULL DEFAULT '',
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        scheme_version INT NOT NULL DEFAULT 1,
        row_count INT NOT NULL DEFAULT 0,
        entered_count INT NOT NULL DEFAULT 0,
        missing_count INT NOT NULL DEFAULT 0,
        status ENUM('Draft','Official') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        parent_sheet_id BIGINT UNSIGNED NULL,
        data_snapshot LONGTEXT NULL,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        UNIQUE KEY uq_ctb_sheet_no (sheet_no),
        KEY idx_ctb_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_tabulation_sheets created");
  }

  if (!(await tableExists(conn, "combined_tabulation_events"))) {
    await conn.query(`
      CREATE TABLE combined_tabulation_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(120) NOT NULL,
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(400) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_cte_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_tabulation_events created");
  }

  await conn.end();
  console.log("tabulation (combined result) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
