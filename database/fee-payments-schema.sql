-- ============================================================
-- Fee Payment (PRD modules 17-18, the parent / student facing half)
--
-- Run: node scripts/apply-fee-payments.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- ONE LEDGER, TWO DOORS
--
-- "Yeh parent/student-facing payment screen ho; office collection
--  Accounting ke Direct Payment mein ho. Dono same invoices aur payment
--  ledger use karein."
--
-- So this module does NOT create a second set of invoices. It builds the
-- request side on top of the tables that already exist:
--
--   fee_invoices          the invoice (unchanged, shared with the office)
--   fee_invoice_items     the fee heads of that invoice
--   fee_payments          the payment ledger (unchanged, shared)
--
-- and adds the four things a parent-facing payment needs that a cash
-- counter does not:
--
--   fee_payment_requests     the parent's request: what, how much, how
--   fee_payment_allocations  which invoice and which fee head the money
--                             is for
--   fee_receipts             the receipt, issued only after verification
--   fee_payment_events       the provider's callbacks, keyed so that the
--                             same provider event can only ever make ONE
--                             receipt
--
-- WHY A PAYMENT IS NOT PAID WHEN THE BROWSER SAYS SO
--
-- "Gateway callback/server verification se Pending > Paid/Failed/Expired;
--  browser success screen akeli payment proof na ho."
--
-- A request starts as PENDING. It only becomes PAID when the server sees
-- a verified gateway callback, or when an accountant verifies a bank
-- transfer. A manual transfer stays PENDING VERIFICATION until that
-- happens. The browser screen is a receipt for the REQUEST, not for the
-- payment.
--
-- WHY A FAILED ATTEMPT DOES NOT CLEAR DUES
--
-- The invoice is only touched when money is actually allocated, which
-- happens on verification. A failed or rejected request leaves the
-- balance exactly as it was, and the money is never allocated twice
-- because the allocation is written in the same transaction as the
-- receipt.
--
-- WHY A REFUND IS SEPARATE
--
-- "Refund separate approved workflow se ho." A refund is its own record
-- with its own approval, and it only touches the invoice balance when it
-- is actually paid. It is never a negative payment smuggled into the
-- ledger.
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------------
-- The policy the school charges and accepts with.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_payment_settings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NULL COMMENT 'NULL = every campus',
  currency VARCHAR(8) NOT NULL DEFAULT 'PKR',

  -- How much of a bill may be paid in one go.
  allow_partial TINYINT(1) NOT NULL DEFAULT 1,
  minimum_part_amount DECIMAL(12,2) NOT NULL DEFAULT 500.00,

  -- Late fee: charged when a bill is past its due date.
  late_fee_type ENUM('None', 'Fixed', 'Percent') NOT NULL DEFAULT 'None',
  late_fee_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  late_fee_grace_days SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  late_fee_label VARCHAR(80) NOT NULL DEFAULT 'Late fee',

  -- An online request that is never confirmed expires.
  online_request_expiry_hours SMALLINT UNSIGNED NOT NULL DEFAULT 48,
  receipt_prefix VARCHAR(12) NOT NULL DEFAULT 'RCP',
  request_prefix VARCHAR(12) NOT NULL DEFAULT 'FPY',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_fee_payment_settings_campus (campus)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The parent's request.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_payment_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  -- The unique reference the parent quotes to the office. Printed on the
  -- browser screen and on the receipt.
  reference VARCHAR(32) NOT NULL,
  family_code VARCHAR(20) NULL,
  parent_account_id INT UNSIGNED NULL,
  admission_no VARCHAR(32) NOT NULL,
  student_name VARCHAR(160) NOT NULL,
  class_name VARCHAR(60) NULL,
  campus VARCHAR(100) NULL,

  method ENUM('Online Gateway', 'Bank Transfer', 'Office Instruction') NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status ENUM('Pending', 'Pending Verification', 'Paid', 'Failed', 'Expired', 'Cancelled') NOT NULL DEFAULT 'Pending',

  -- Gateway bookkeeping.
  provider VARCHAR(40) NULL,
  provider_reference VARCHAR(80) NULL,
  bank_reference VARCHAR(80) NULL COMMENT 'The transfer reference the parent quotes',
  proof_note VARCHAR(255) NULL,
  office_note VARCHAR(255) NULL,

  expires_at DATETIME NULL,
  failure_reason VARCHAR(255) NULL,

  created_by VARCHAR(120) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Removable sample data',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at DATETIME NULL,
  verified_at DATETIME NULL,
  verified_by VARCHAR(120) NULL,
  receipt_id BIGINT UNSIGNED NULL,

  UNIQUE KEY uq_fee_payment_requests_reference (reference),
  KEY idx_fee_payment_requests_status (status),
  KEY idx_fee_payment_requests_family (family_code),
  KEY idx_fee_payment_requests_parent (parent_account_id),
  KEY idx_fee_payment_requests_student (admission_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Where the money goes: invoice and fee head.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_payment_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  invoice_id BIGINT UNSIGNED NOT NULL,
  invoice_no VARCHAR(32) NOT NULL,
  fee_type VARCHAR(120) NULL COMMENT 'NULL = the whole invoice',
  amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fee_payment_allocations_request (request_id),
  KEY idx_fee_payment_allocations_invoice (invoice_id),
  CONSTRAINT fk_fee_payment_allocations_request
    FOREIGN KEY (request_id) REFERENCES fee_payment_requests (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The receipt. Issued once, when the payment is verified.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_no VARCHAR(32) NOT NULL,
  request_id BIGINT UNSIGNED NOT NULL,
  request_reference VARCHAR(32) NOT NULL,
  family_code VARCHAR(20) NULL,
  parent_account_id INT UNSIGNED NULL,
  admission_no VARCHAR(32) NOT NULL,
  student_name VARCHAR(160) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  method VARCHAR(40) NOT NULL,
  bank_reference VARCHAR(80) NULL,
  breakdown VARCHAR(500) NULL COMMENT 'Invoice and fee head breakdown, in words',
  issued_at DATETIME NOT NULL,
  issued_by VARCHAR(120) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fee_receipts_no (receipt_no),
  UNIQUE KEY uq_fee_receipts_request (request_id),
  KEY idx_fee_receipts_parent (parent_account_id),
  KEY idx_fee_receipts_student (admission_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Provider callbacks and manual actions, keyed so the same event can
-- only ever be applied once.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_payment_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_key VARCHAR(120) NOT NULL COMMENT 'The provider event id - the idempotency key',
  request_id BIGINT UNSIGNED NULL,
  receipt_id BIGINT UNSIGNED NULL,
  source ENUM('Gateway', 'Bank Verification', 'Office Verification') NOT NULL,
  outcome ENUM('Applied', 'Duplicate', 'Ignored', 'Failed') NOT NULL,
  amount DECIMAL(12,2) NULL,
  payload VARCHAR(500) NULL,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fee_payment_events_key (event_key),
  KEY idx_fee_payment_events_request (request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Refunds: a separate workflow with its own approval.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_refunds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  refund_no VARCHAR(32) NOT NULL,
  receipt_id BIGINT UNSIGNED NULL,
  request_id BIGINT UNSIGNED NULL,
  invoice_id BIGINT UNSIGNED NOT NULL,
  invoice_no VARCHAR(32) NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  student_name VARCHAR(160) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('Requested', 'Approved', 'Paid', 'Rejected') NOT NULL DEFAULT 'Requested',
  requested_by VARCHAR(120) NULL,
  requested_at DATETIME NOT NULL,
  approved_by VARCHAR(120) NULL,
  approved_at DATETIME NULL,
  rejection_reason VARCHAR(255) NULL,
  paid_at DATETIME NULL,
  paid_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fee_refunds_no (refund_no),
  KEY idx_fee_refunds_invoice (invoice_id),
  KEY idx_fee_refunds_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The parent notification that follows a receipt.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_payment_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT UNSIGNED NOT NULL,
  parent_account_id INT UNSIGNED NULL,
  channel ENUM('App', 'SMS', 'Email') NOT NULL DEFAULT 'App',
  message VARCHAR(500) NOT NULL,
  status ENUM('Queued', 'Sent', 'Failed') NOT NULL DEFAULT 'Queued',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fee_payment_notifications_receipt (receipt_id),
  KEY idx_fee_payment_notifications_parent (parent_account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
