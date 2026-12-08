/**
 * Test Management > Position Holders (For Particular Test) schema.
 *
 *   "Approved test/class select > eligibility rule, tie policy aur
 *    absent/exempt treatment preview > calculate rank > reviewer
 *    approve > publish with results. Equal marks ko configured equal
 *    rank ya declared tie-breaker; hidden manual preference nahi."
 *
 * Tables:
 *   test_position_holders - one row per position entry, versioned per
 *                    test. Rule choices (eligibility / tie / special)
 *                    are stamped on every row so the ranks are fully
 *                    explainable; ties are recorded in `tie_note`.
 *                    Draft -> Approved -> Published (audit through the
 *                    test's `test_events` trail). No manual override.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-position-holders.js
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

  if (!(await tableExists(conn, "test_position_holders"))) {
    await conn.query(`
      CREATE TABLE test_position_holders (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        test_id BIGINT UNSIGNED NOT NULL,
        test_name VARCHAR(150) NOT NULL DEFAULT '',
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        subject_name VARCHAR(120) NOT NULL DEFAULT '',
        max_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        pass_marks DECIMAL(8,2) NOT NULL DEFAULT 0.00,
        position_no INT NOT NULL,
        student_id BIGINT UNSIGNED NOT NULL,
        admission_no VARCHAR(40) NOT NULL DEFAULT '',
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        section VARCHAR(20) NOT NULL DEFAULT '',
        roll_number VARCHAR(20) NOT NULL DEFAULT '',
        obtained DECIMAL(8,2) NULL,
        percentage DECIMAL(6,2) NULL,
        tie_note VARCHAR(255) NOT NULL DEFAULT '',
        status ENUM('Draft','Approved','Published') NOT NULL DEFAULT 'Draft',
        version INT NOT NULL DEFAULT 1,
        eligibility_rule VARCHAR(60) NOT NULL DEFAULT '',
        tie_policy VARCHAR(60) NOT NULL DEFAULT '',
        special_rule VARCHAR(60) NOT NULL DEFAULT '',
        eligible_count INT NOT NULL DEFAULT 0,
        excluded_count INT NOT NULL DEFAULT 0,
        approved_by VARCHAR(120) NOT NULL DEFAULT '',
        approved_at DATETIME NULL,
        published_at DATETIME NULL,
        created_by VARCHAR(120) NOT NULL DEFAULT '',
        created_by_id BIGINT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NULL,
        KEY idx_tph_test (test_id, version, position_no)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    console.log("test_position_holders created");
  }

  await conn.end();
  console.log("position holders applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
