/**
 * Expense Management - Add / Manage Expense schema.
 *
 * Four tables:
 *   expense_categories    - name, code, optional monthly_budget + approval
 *                           threshold (the optional budget-threshold rule)
 *   expense_accounts      - the school's payment accounts (cash / bank /
 *                           wallet) every expense is paid FROM
 *   expenses              - the bill register: Draft > Submitted >
 *                           Approved (unpaid AND DISTINCT) > Posted (paid),
 *                           Rejected, Reversed
 *   expense_ledger_entries- the expense book: Post and Reversal rows -
 *                           debit the category, credit the payment account
 *
 * The account balances are DERIVED from the ledger, never stored.
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-expense-management.js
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
    CREATE TABLE IF NOT EXISTS expense_categories (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      code VARCHAR(16) NOT NULL DEFAULT '',
      ledger_account VARCHAR(60) NOT NULL DEFAULT '',
      campus_scope VARCHAR(100) NOT NULL DEFAULT 'All Campuses',
      monthly_budget DECIMAL(12,2) NULL,
      approval_threshold DECIMAL(12,2) NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_expense_cat_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS expense_accounts (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      account_type ENUM('Cash', 'Bank', 'Mobile Wallet', 'Cheque') NOT NULL DEFAULT 'Cash',
      account_reference VARCHAR(60) NOT NULL DEFAULT '',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_expense_acc_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS expenses (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      expense_no VARCHAR(24) NOT NULL DEFAULT '',
      expense_date DATE NOT NULL,
      campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
      category_id BIGINT UNSIGNED NOT NULL,
      vendor VARCHAR(120) NOT NULL,
      description VARCHAR(255) NOT NULL DEFAULT '',
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      account_id BIGINT UNSIGNED NOT NULL,
      method ENUM('Cash', 'Bank Transfer', 'Cheque', 'Mobile Wallet') NOT NULL DEFAULT 'Cash',
      reference VARCHAR(60) NOT NULL DEFAULT '',
      attachment_name VARCHAR(160) NOT NULL DEFAULT '',
      attachment_url VARCHAR(255) NOT NULL DEFAULT '',
      status ENUM('Draft', 'Submitted', 'Approved', 'Rejected', 'Posted', 'Reversed') NOT NULL DEFAULT 'Draft',
      adjustment_of BIGINT UNSIGNED NULL,
      approved_by VARCHAR(120) NULL,
      approved_at DATETIME NULL,
      rejection_reason VARCHAR(255) NULL,
      posted_at DATETIME NULL,
      posted_by VARCHAR(120) NULL,
      reversed_at DATETIME NULL,
      reversed_by VARCHAR(120) NULL,
      reversal_note VARCHAR(255) NULL,
      over_budget_flag TINYINT(1) NOT NULL DEFAULT 0,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_expense_no (expense_no),
      KEY idx_expense_status (status),
      KEY idx_expense_date (expense_date),
      KEY idx_expense_cat (category_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    CREATE TABLE IF NOT EXISTS expense_ledger_entries (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      expense_id BIGINT UNSIGNED NOT NULL,
      entry_type ENUM('Post', 'Reversal') NOT NULL,
      category_id BIGINT UNSIGNED NOT NULL,
      account_id BIGINT UNSIGNED NOT NULL,
      amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      note VARCHAR(255) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_expense_ledger_exp (expense_id),
      KEY idx_expense_ledger_cat (category_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  /* upgrades for installs that already ran the older applier - MUST run
     before the seed insert below touches the new columns */
  const [catCols] = await conn.query("SHOW COLUMNS FROM expense_categories");
  const catColNames = catCols.map((r) => r.Field);
  if (!catColNames.includes("ledger_account")) {
    await conn.query("ALTER TABLE expense_categories ADD COLUMN ledger_account VARCHAR(60) NOT NULL DEFAULT '' AFTER code");
  }
  if (!catColNames.includes("campus_scope")) {
    await conn.query("ALTER TABLE expense_categories ADD COLUMN campus_scope VARCHAR(100) NOT NULL DEFAULT 'All Campuses' AFTER ledger_account");
  }
  if (!catColNames.includes("created_by")) {
    await conn.query("ALTER TABLE expense_categories ADD COLUMN created_by VARCHAR(120) NOT NULL DEFAULT '' AFTER is_active");
  }
  await conn.query(`
    INSERT INTO expense_categories (name, code, ledger_account, campus_scope, monthly_budget, approval_threshold)
    VALUES
      ('Utilities', 'UTL', '5001 · Utilities Expense', 'All Campuses', 80000.00, 40000.00),
      ('Transport', 'TRN', '5002 · Transport Expense', 'All Campuses', 60000.00, 30000.00),
      ('Office Supplies', 'OFF', '5003 · Stationery & Supplies', 'All Campuses', 30000.00, 15000.00),
      ('Maintenance', 'MNT', '5004 · Repairs & Maintenance', 'All Campuses', 50000.00, 25000.00),
      ('Events', 'EVT', '5005 · School Events', 'All Campuses', 25000.00, 15000.00),
      ('Miscellaneous', 'MSC', '5099 · Misc Expense', 'All Campuses', NULL, 20000.00)
    ON DUPLICATE KEY UPDATE name = VALUES(name)
  `);

  await conn.query(`
    UPDATE expense_categories SET ledger_account = CASE code
      WHEN 'UTL' THEN '5001 · Utilities Expense'
      WHEN 'TRN' THEN '5002 · Transport Expense'
      WHEN 'OFF' THEN '5003 · Stationery & Supplies'
      WHEN 'MNT' THEN '5004 · Repairs & Maintenance'
      WHEN 'EVT' THEN '5005 · School Events'
      WHEN 'MSC' THEN '5099 · Misc Expense'
    END WHERE ledger_account = ''
  `);
  await conn.query(`
    UPDATE expense_categories SET campus_scope = 'All Campuses'
      WHERE campus_scope = '' OR campus_scope IS NULL
  `);
  await conn.query(`
    INSERT INTO expense_accounts (name, account_type, account_reference)
    VALUES
      ('Cash Counter', 'Cash', 'Main Campus petty cash'),
      ('Meezan Bank - Jinnah Road', 'Bank', '0912-0101994521'),
      ('JazzCash Wallet', 'Mobile Wallet', '0300-1234567'),
      ('Cheque Payments', 'Cheque', 'School cheque book')
    ON DUPLICATE KEY UPDATE name = VALUES(name)
  `);

  const [tables] = await conn.query("SHOW TABLES");
  const names = tables.map((t) => Object.values(t)[0]).filter((n) => /^expense/.test(n));
  names.forEach((n) => console.log("exists:", n));

  await conn.end();
  console.log("expense management applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
