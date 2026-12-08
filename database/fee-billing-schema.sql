-- ============================================================
-- Financial rules that apply to EVERY fee screen (PRD modules 17-18)
--
-- Run: node scripts/apply-fee-billing.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- THE RULES, IN ONE PLACE
--
-- 1. INVOICE STATUS: Draft, Issued, Partially Paid, Paid, Overdue, Voided.
--    Overdue is DERIVED from the due date and the remaining balance, so it
--    is never stored and never drifts. A bill that is not due, or that is
--    fully paid, is not overdue whatever the row says.
--
-- 2. PAYMENT STATUS: Pending Verification, Posted, Rejected, Reversed,
--    Refunded.
--
-- 3. A RECEIPT IS THE PROOF OF A POSTED PAYMENT. An invoice is a bill,
--    not a proof that money arrived.
--
-- 4. EVERY FEE LINE carries: student, enrollment, fee head, service
--    period, amount, approved discount, tax when one is configured, and a
--    due date. That is what makes a bill explainable line by line.
--
-- 5. OPENING DUES are imported with a migration reference, so the money
--    that was owed before the system existed still has a source.
--
-- 6. STUDENT OUTSTANDING = issued charges - posted credit adjustments -
--    allocated net payments.
--
-- 7. AN UNALLOCATED ADVANCE IS A LIABILITY, NOT A PAYMENT. It reduces
--    nothing until it is applied to an invoice.
--
-- 8. THE SAME CHARGE CANNOT BE GENERATED TWICE for the same student,
--    fee head, service period and charge type. A legitimate extra charge
--    carries an explicit unique reference, and that is what makes it
--    different. The rule is enforced by the database, not by good
--    intentions.
--
-- 9. A POSTED INVOICE OR PAYMENT IS NEVER DELETED AND NEVER
--    OVERWRITTEN. It is corrected with a credit or debit adjustment, a
--    reversal, or a refund - each with its own approval.
--
-- 10. EVERY TRANSACTION LEAVES BALANCED LEDGER ENTRIES. Billing,
--     collection and refund are separate transactions and separate
--     reports, so the three never blur into one another.
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------------
-- The fee plan: what a class is charged, and from when.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_plans (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  section_name VARCHAR(32) NULL COMMENT 'NULL = every section of the class',
  fee_head VARCHAR(120) NOT NULL,
  charge_type ENUM('Tuition', 'Transport', 'Admission', 'Library', 'Exam', 'Other', 'Opening Dues') NOT NULL DEFAULT 'Tuition',
  amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  frequency ENUM('Monthly', 'One-Time', 'Annual', 'Term') NOT NULL DEFAULT 'Monthly',
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  include_transport TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Transport is added to the monthly bill',
  tax_name VARCHAR(60) NULL,
  tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0.000 COMMENT 'A percentage, 0.000 when no tax applies',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_fee_plans_scope (campus, session_name, class_name),
  KEY idx_fee_plans_active (is_active, effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The fee line. Every charge on every invoice lives here.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_charges (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  student_name VARCHAR(160) NOT NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  campus VARCHAR(100) NULL,
  session_name VARCHAR(32) NULL,
  enrollment_id BIGINT UNSIGNED NULL COMMENT 'The enrollment this charge belongs to',

  fee_head VARCHAR(120) NOT NULL,
  charge_type ENUM('Tuition', 'Transport', 'Admission', 'Library', 'Exam', 'Other', 'Opening Dues') NOT NULL DEFAULT 'Tuition',
  service_period_start DATE NOT NULL,
  service_period_end DATE NOT NULL,
  service_month VARCHAR(7) NULL COMMENT 'YYYY-MM, for a monthly bill',

  quantity DECIMAL(10,2) NOT NULL DEFAULT 1.00,
  unit_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'An APPROVED discount only',
  tax_name VARCHAR(60) NULL,
  tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0.000,
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  net_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  due_date DATE NOT NULL,

  -- The key that stops the same charge being generated twice. An extra
  -- charge that is genuinely different carries a unique reference, and
  -- that is what makes it different.
  dup_key VARCHAR(255) NOT NULL,
  unique_reference VARCHAR(60) NOT NULL DEFAULT '' COMMENT 'Empty for a normal charge',

  is_opening TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Opening dues brought in from the old system',
  migration_reference VARCHAR(60) NULL COMMENT 'Where the opening dues came from',
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_fee_charges_duplicate (dup_key, unique_reference),
  KEY idx_fee_charges_invoice (invoice_id),
  KEY idx_fee_charges_student (admission_no),
  KEY idx_fee_charges_service (service_month),
  KEY idx_fee_charges_opening (migration_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The double-entry ledger. Every transaction leaves balanced entries.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  txn_type ENUM('Billing', 'Collection', 'Adjustment', 'Reversal', 'Refund', 'Advance') NOT NULL,
  txn_ref VARCHAR(60) NOT NULL COMMENT 'The invoice, payment, adjustment or advance this belongs to',
  account_code VARCHAR(60) NOT NULL COMMENT 'Fee Income, Fee Receivable, Cash, Bank, Advance Liability, Discount, Tax',
  debit DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  credit DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  invoice_id BIGINT UNSIGNED NULL,
  payment_id BIGINT UNSIGNED NULL,
  charge_id BIGINT UNSIGNED NULL,
  admission_no VARCHAR(32) NULL,
  description VARCHAR(255) NULL,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  KEY idx_fee_ledger_txn (txn_type, txn_ref),
  KEY idx_fee_ledger_invoice (invoice_id),
  KEY idx_fee_ledger_admission (admission_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The bulk billing job and its per-student records.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_billing_jobs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  billing_month VARCHAR(7) NOT NULL COMMENT 'YYYY-MM',
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  include_transport TINYINT(1) NOT NULL DEFAULT 0,
  transport_route_id INT UNSIGNED NULL COMMENT 'Route selected for a monthly transport charge',
  status ENUM('Draft', 'Review', 'Issued', 'Failed') NOT NULL DEFAULT 'Draft',
  total_records INT UNSIGNED NOT NULL DEFAULT 0,
  success_count INT UNSIGNED NOT NULL DEFAULT 0,
  error_count INT UNSIGNED NOT NULL DEFAULT 0,
  retry_count INT UNSIGNED NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  issued_at DATETIME NULL,
  issued_by VARCHAR(120) NULL,

  KEY idx_fee_billing_jobs_scope (campus, session_name, billing_month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fee_billing_job_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_id INT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  student_name VARCHAR(160) NOT NULL,
  status ENUM('Success', 'Error', 'Failed', 'Skipped') NOT NULL DEFAULT 'Success',
  invoice_id BIGINT UNSIGNED NULL,
  invoice_no VARCHAR(32) NULL,
  error_message VARCHAR(255) NULL,
  attempt SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  is_retry TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_fee_billing_job_records_job (job_id),
  KEY idx_fee_billing_job_records_status (job_id, status),
  CONSTRAINT fk_fee_billing_job_records_job
    FOREIGN KEY (job_id) REFERENCES fee_billing_jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Adjustments, reversals and refunds. The only way a posted record is
-- ever corrected.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_adjustments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  adjustment_no VARCHAR(32) NOT NULL,
  type ENUM('Credit Adjustment', 'Debit Adjustment', 'Reversal', 'Refund') NOT NULL,
  target_type ENUM('Invoice', 'Payment') NOT NULL,
  invoice_id BIGINT UNSIGNED NULL,
  payment_id BIGINT UNSIGNED NULL,
  amount DECIMAL(12,2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('Requested', 'Approved', 'Applied', 'Rejected') NOT NULL DEFAULT 'Requested',
  requested_by VARCHAR(120) NULL,
  requested_at DATETIME NOT NULL,
  approved_by VARCHAR(120) NULL,
  approved_at DATETIME NULL,
  applied_at DATETIME NULL,
  ledger_ref VARCHAR(60) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_fee_adjustments_no (adjustment_no),
  KEY idx_fee_adjustments_invoice (invoice_id),
  KEY idx_fee_adjustments_payment (payment_id),
  KEY idx_fee_adjustments_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Tax, when the school configures one.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_tax_rules (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  fee_head VARCHAR(120) NULL,
  tax_name VARCHAR(60) NOT NULL,
  tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0.000,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fee_tax_rules_scope (campus, class_name, fee_head)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
