/**
 * Test Management > Position Holders (For Combined Result) schema.
 *
 *   "Approved combined scheme/class > same ranking eligibility apply
 *    on weighted result > verify > publish. Different max-marks
 *    totals ko raw marks se unfair compare na karein; defined
 *    percentage/ranking base use ho."
 *
 * Tables:
 *   combined_position_holders - one row per position entry, versioned
 *                    per scheme. Ranked by the scheme's consolidated
 *                    weighted percentage (never raw marks across
 *                    different max-marks totals). Tie decisions are
 *                    stamped in `tie_note`; lifecycle Draft -> Approved
 *                    -> Published.
 *   combined_position_events - audit trail (scheme-tied module).
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-position-holders-combined.js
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

  if (!(await tableExists(conn, "combined_position_holders"))) {
    await conn.query(`
      CREATE TABLE combined_position_holders (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        scheme_no VARCHAR(24) NOT NULL DEFAULT '',
        scheme_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        scheme_version INT NOT NULL DEFAULT 1,
        position_no INT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        section VARCHAR(20) NOT NULL DEFAULT '',
        roll_number VARCHAR(20) NOT NULL DEFAULT '',
        combined_percentage DECIMAL(6,2) NULL,
        grade VARCHAR(12) NOT NULL DEFAULT '',
        tests_entered INT NOT NULL DEFAULT 0,
        tests_total INT NOT NULL DEFAULT 0,
        tie_note VARCHAR(255) NOT NULL DEFAULT '',
        status ENUM('Draft','Approved','Published') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        eligibility_rule VARCHAR(60) NOT NULL DEFAULT '',
        tie_policy VARCHAR(60) NOT NULL DEFAULT '',
        ranking_base VARCHAR(60) NOT NULL DEFAULT 'Consolidated weighted %',
        eligible_count INT NOT NULL DEFAULT 0,
        excluded_count INT NOT NULL DEFAULT 0,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        published_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        KEY idx_cph_scheme (scheme_id, version, position_no)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_position_holders created");
  }

  if (!(await tableExists(conn, "combined_position_events"))) {
    await conn.query(`
      CREATE TABLE combined_position_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        event VARCHAR(120) NOT NULL,
        actor VARCHAR(120) NOT NULL DEFAULT '',
        note VARCHAR(400) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_cpe_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_position_events created");
  }

  await conn.end();
  console.log("position holders (combined result) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
