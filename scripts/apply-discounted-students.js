/**
 * Discounted Students (PRD: accounting > discounted students).
 *
 *   "Campus/class/head/discount type/expiry filters > list: base rate,
 *    discount, net rate, approver aur validity. Add/Edit request >
 *    eligible heads aur stacking rule preview > approval >
 *    effective-date apply. Expired concession auto stop future fees
 *    par; paid history unaffected. Report mein concession amount aur
 *    discounted student count alag hon."
 *
 * What this installs:
 *
 *   fee_concessions        one student-level concession request with its
 *                          full approval trail (Draft -> Pending Approval
 *                          -> Approved/Rejected, or Cancelled later).
 *                          effective_from applies it to future billing,
 *                          effective_to (NULL = open-ended) expires it.
 *   fee_concession_heads   the eligible fee heads, in priority order -
 *                          mirroring fee_family_discount_heads.
 *   fee_charges.concession_id   the billing engine stamps the concession
 *                          that gave each discount line, so the report
 *                          can measure ACTUAL concession money in issued
 *                          bills - not an estimate.
 *
 * The concession never touches money that already moved: an expired or
 * cancelled concession only stops being read by future billing runs, so
 * paid history is untouched.
 *
 * Usage: node scripts/apply-discounted-students.js   (safe to re-run)
 */
const mysql = require("mysql2/promise");

async function hasTable(conn, table) {
  const [rows] = await conn.query("SHOW TABLES LIKE ?", [table]);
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

  if (!(await hasTable(conn, "fee_concessions"))) {
    await conn.query(`
      CREATE TABLE fee_concessions (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        admission_no VARCHAR(32) NOT NULL,
        student_name VARCHAR(160) NOT NULL,
        class_name VARCHAR(60) NOT NULL DEFAULT '',
        campus VARCHAR(100) NOT NULL,
        session_name VARCHAR(32) NOT NULL,
        discount_type ENUM('Percent', 'Fixed') NOT NULL DEFAULT 'Percent',
        discount_value DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        status ENUM('Draft', 'Pending Approval', 'Approved', 'Rejected', 'Cancelled') NOT NULL DEFAULT 'Draft',
        effective_from DATE NULL,
        effective_to DATE NULL,
        reason VARCHAR(255) NULL,
        notes VARCHAR(255) NULL,
        requested_by VARCHAR(120) NULL,
        submitted_at DATETIME NULL,
        approved_by VARCHAR(120) NULL,
        approved_at DATETIME NULL,
        decided_at DATETIME NULL,
        decision_reason VARCHAR(255) NULL,
        cancelled_by VARCHAR(120) NULL,
        cancelled_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_fc_student (admission_no, session_name),
        KEY idx_fc_status (status, campus)
      )`);
    console.log("created: fee_concessions");
  } else {
    console.log("exists: fee_concessions");
  }

  if (!(await hasTable(conn, "fee_concession_heads"))) {
    await conn.query(`
      CREATE TABLE fee_concession_heads (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        concession_id INT UNSIGNED NOT NULL,
        head_code VARCHAR(30) NOT NULL DEFAULT '',
        head_name VARCHAR(120) NOT NULL,
        priority INT UNSIGNED NOT NULL DEFAULT 0,
        KEY idx_fch_concession (concession_id)
      )`);
    console.log("created: fee_concession_heads");
  } else {
    console.log("exists: fee_concession_heads");
  }

  const [chargeCols] = await conn.query("SHOW COLUMNS FROM fee_charges LIKE 'concession_id'");
  if (!chargeCols.length) {
    await conn.query("ALTER TABLE fee_charges ADD COLUMN concession_id BIGINT UNSIGNED NULL, ADD KEY idx_fc_charge_concession (concession_id)");
    console.log("altered: fee_charges.concession_id");
  } else {
    console.log("exists: fee_charges.concession_id");
  }

  await conn.end();
  console.log("discounted students applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
