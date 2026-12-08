-- ============================================================
-- Print Dues Report (PRD module 05: Print Dues Report).
--
-- Run: node scripts/apply-dues-report.js
--
-- The whole point of these two tables is the rule:
--   "Unapplied advance separately show; issued dues se do baar subtract na ho."
--
-- An advance is money received that is not yet tied to a bill. Once it is
-- consumed by an invoice it stops being an advance and becomes part of that
-- invoice's paid_amount. Mixing the two is how a family gets told they owe
-- money they already paid:
--
--   advance 1000, 400 applied to INV-1 (total 400)
--     WRONG: dues = (400 - paid) - advance_unapplied ... then subtracting
--            1000 again somewhere else, or showing the unapplied 1000 as if
--            it were still available on top of a settled invoice.
--   RIGHT: INV-1 balance = 400 - 400 = 0
--          unapplied advance = 1000 - 400 = 600, reported on its own line
--          family dues = 0, and the 600 is a CREDIT, not a deduction.
--
-- So: allocations are rows, not a counter. `fee_advances.amount` never
-- changes; how much is spent is computed from the allocation rows. A counter
-- column can drift out of step with the invoice it was applied to, and then
-- the same rupee is subtracted twice.
-- ============================================================
USE schoollms;

-- Money received without a bill against it.
CREATE TABLE IF NOT EXISTS fee_advances (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,

  -- The advance belongs to one student's account. Family-level reporting
  -- aggregates from here through parent_student_links rather than storing a
  -- second copy against the family, which is how a family total and a child
  -- total drift apart.
  admission_no VARCHAR(32) NOT NULL,

  amount DECIMAL(12,2) NOT NULL,

  method ENUM('Cash', 'Bank Transfer', 'Card', 'Cheque', 'Online') NOT NULL DEFAULT 'Cash',
  reference VARCHAR(80) NULL,
  received_by VARCHAR(100) NULL,
  received_at DATETIME NOT NULL,
  notes VARCHAR(255) NULL,

  -- Reversed rather than deleted: a reversed advance stays visible so the
  -- receipt history does not change shape.
  status ENUM('Active', 'Reversed') NOT NULL DEFAULT 'Active',
  reversed_at DATETIME NULL,
  reversed_by VARCHAR(100) NULL,
  reversal_reason VARCHAR(255) NULL,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  INDEX idx_adv_admission (admission_no),
  INDEX idx_adv_status (status),
  CONSTRAINT fk_adv_student FOREIGN KEY (admission_no) REFERENCES students (admission_no) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- How much of each advance went into which invoice.
--
-- UNIQUE (advance_id, invoice_id) means one advance cannot be allocated twice
-- to the same invoice, and the sum of allocations is the only thing that
-- decides how much of an advance is spent.
CREATE TABLE IF NOT EXISTS fee_advance_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  advance_id BIGINT UNSIGNED NOT NULL,
  invoice_id BIGINT UNSIGNED NOT NULL,

  amount DECIMAL(12,2) NOT NULL,

  allocated_by VARCHAR(100) NULL,
  allocated_at DATETIME NOT NULL,
  note VARCHAR(255) NULL,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_advance_invoice (advance_id, invoice_id),
  INDEX idx_alloc_invoice (invoice_id),
  INDEX idx_alloc_advance (advance_id),
  CONSTRAINT fk_alloc_advance FOREIGN KEY (advance_id) REFERENCES fee_advances (id) ON DELETE CASCADE,
  CONSTRAINT fk_alloc_invoice FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;