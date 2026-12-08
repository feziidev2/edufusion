/**
 * Test Management > Assign Grades (For Combined Result) schema.
 *
 *   "Class/term select > included tests and weights choose >
 *    missing/absent/exempt rules choose > combined scale apply >
 *    preview sample results > approve version. Published combined
 *    scheme edit se pehle new version aur reapproval required."
 *
 * Tables:
 *   combined_result_schemes       - one scheme per class/term (versioned)
 *   combined_result_scheme_tests  - included tests + weights
 *   combined_result_scheme_rules  - missing/absent/exempt/rounding rules
 *                                  + combined grading scale
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-assign-grades-combined.js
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

  if (!(await tableExists(conn, "combined_result_schemes"))) {
    await conn.query(`
      CREATE TABLE combined_result_schemes (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_no VARCHAR(24) NOT NULL,
        name VARCHAR(150) NOT NULL,
        academic_year_id BIGINT UNSIGNED NULL,
        academic_year_name VARCHAR(60) NOT NULL DEFAULT '',
        term VARCHAR(40) NOT NULL DEFAULT '',
        class_id BIGINT UNSIGNED NULL,
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL DEFAULT '',
        status ENUM('Draft','Approved','Published','Archived') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        parent_scheme_id BIGINT UNSIGNED NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        published_at DATETIME NULL,
        UNIQUE KEY uq_crs_scheme_no (scheme_no),
        KEY idx_crs_class (class_id, term)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_result_schemes created");
  }

  if (!(await tableExists(conn, "combined_result_scheme_tests"))) {
    await conn.query(`
      CREATE TABLE combined_result_scheme_tests (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        test_id BIGINT UNSIGNED NOT NULL,
        test_name VARCHAR(150) NOT NULL DEFAULT '',
        weight DECIMAL(6,2) NOT NULL DEFAULT 0.00,
        sort_order INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_crst (scheme_id, test_id),
        KEY idx_crst_scheme (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_result_scheme_tests created");
  }

  if (!(await tableExists(conn, "combined_result_scheme_rules"))) {
    await conn.query(`
      CREATE TABLE combined_result_scheme_rules (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        scheme_id BIGINT UNSIGNED NOT NULL,
        missing_test_rule ENUM('Skip weight (redistribute)','Treat as zero','Exclude student') NOT NULL DEFAULT 'Skip weight (redistribute)',
        absent_rule ENUM('Treat as zero','Exclude from combined','Mark absent') NOT NULL DEFAULT 'Treat as zero',
        exempt_rule ENUM('Exclude weight','Treat as zero') NOT NULL DEFAULT 'Exclude weight',
        withheld_rule ENUM('Withhold combined result','Show partial') NOT NULL DEFAULT 'Withhold combined result',
        rounding_policy VARCHAR(40) NOT NULL DEFAULT '2 decimals',
        combined_scale_id BIGINT UNSIGNED NULL,
        UNIQUE KEY uq_crsr (scheme_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("combined_result_scheme_rules created");
  }

  await conn.end();
  console.log("assign grades (combined result) applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
