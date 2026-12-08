/**
 * Family Fee Calculator (PRD: family fee calculator).
 *
 *   "Family select > active children/class fees load > sibling discount
 *    rule, eligible heads aur priority order choose > before/after
 *    totals preview > Save Quote ya Submit Discount Approval.
 *    Calculation apne aap ledger/payment create na kare. Approval ke
 *    baad student fee plans par effective date se discount attach;
 *    family discount do baar apply na ho."
 *
 * What this installs:
 *
 *   fee_family_discount_rules   one rule per family + session, quote
 *                               through approval
 *   fee_family_discount_heads   the eligible heads, in priority order
 *
 * The calculator itself never writes a ledger or payment row; approval
 * just makes the rule effective, and the billing engine then carries
 * the discount on the children's monthly charges from that date.
 *
 * Usage: node scripts/apply-family-discounts.js   (safe to re-run)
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
    CREATE TABLE IF NOT EXISTS fee_family_discount_rules (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      family_code VARCHAR(32) NOT NULL,
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      session_name VARCHAR(32) NOT NULL,
      rule_name VARCHAR(120) NOT NULL,
      discount_type ENUM('Percent', 'Fixed') NOT NULL DEFAULT 'Percent',
      discount_value DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
      status ENUM('Quote', 'Pending Approval', 'Approved', 'Rejected') NOT NULL DEFAULT 'Quote',
      effective_from DATE NULL,
      effective_to DATE NULL,
      notes VARCHAR(255) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      requested_by VARCHAR(120) NULL,
      submitted_at DATETIME NULL,
      approved_at DATETIME NULL,
      approved_by VARCHAR(120) NULL,
      decided_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_ffdr (family_code, session_name, rule_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_family_discount_rules");

  await conn.query(`
    CREATE TABLE IF NOT EXISTS fee_family_discount_heads (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      rule_id INT UNSIGNED NOT NULL,
      head_code VARCHAR(30) NOT NULL,
      head_name VARCHAR(120) NOT NULL,
      priority INT UNSIGNED NOT NULL DEFAULT 0,
      CONSTRAINT fk_ffdh_rule FOREIGN KEY (rule_id) REFERENCES fee_family_discount_rules (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log("table: fee_family_discount_heads");

  await conn.end();
  console.log("family fee calculator applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
