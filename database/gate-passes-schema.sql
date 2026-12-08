-- ============================================================
-- Print Gate Passes (PRD module 05: Print Gate Passes).
--
-- Run: node scripts/apply-gate-passes.js
--
-- Rules this schema encodes:
--   "Reprint same pass ho, naya authorization nahi."
--      One pass is one authorization. Reprinting must never mint a second
--      row, so (student_id, issued_on, pickup_adult_cnic) is UNIQUE and
--      reprint_count lives on the same row. A reprint bumps the counter and
--      writes an audit entry; it does not create a pass the gate has never
--      seen before.
--
--   "Expired/used/revoked pass reject"
--      status is the gate's decision, expiry_at is the clock. Both are
--      checked at scan time rather than trusted from a printed label.
--
--   "Emergency override reason aur approver logged ho."
--      A pass used past its window still records who let it through and why,
--      because the whole point of an override is that someone owned it.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS gate_passes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  -- Human-readable pass number, printed on the slip.
  pass_no VARCHAR(24) NOT NULL UNIQUE,

  -- Who the pass is for. Kept as the student id rather than the admission
  -- number so a student who is transferred keeps one identity.
  student_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,

  -- The adult authorised to collect the child. Their CNIC is stored because
  -- the gate checks identity against a document, and a name is not identity.
  pickup_adult_name VARCHAR(160) NOT NULL,
  pickup_adult_cnic VARCHAR(40) NOT NULL,
  pickup_adult_phone VARCHAR(40) NULL,
  pickup_relation VARCHAR(40) NULL,

  -- What the pass authorises and for how long.
  issued_on DATE NOT NULL,
  expires_at DATETIME NOT NULL,
  reason VARCHAR(255) NOT NULL,

  -- Lifecycle: Issued -> Used (collected) | Rejected | Revoked.
  -- Expired is derived from expires_at at gate time, not stored, so a pass
  -- never sits in a state that disagrees with the clock.
  status ENUM('Issued', 'Used', 'Rejected', 'Revoked') NOT NULL DEFAULT 'Issued',

  -- Gate side.
  used_at DATETIME NULL,
  used_by VARCHAR(100) NULL,

  -- Reprint bookkeeping. Reprinting reuses this row.
  reprint_count INT UNSIGNED NOT NULL DEFAULT 0,
  last_printed_at DATETIME NULL,

  created_by VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  -- One authorisation per adult per child per day. Re-issuing on the same day
  -- is a reprint, which the API detects from this key.
  UNIQUE KEY uq_pass_authorization (student_id, issued_on, pickup_adult_cnic),
  INDEX idx_gate_status (status),
  INDEX idx_gate_expires (expires_at),
  INDEX idx_gate_admission (admission_no),
  INDEX idx_gate_passno (pass_no),
  CONSTRAINT fk_gate_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every gate event and every staff action on a pass. An override that left no
-- row here would be indistinguishable from an override that never happened.
CREATE TABLE IF NOT EXISTS gate_pass_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  pass_id BIGINT UNSIGNED NOT NULL,

  -- Issued | Reprinted | Validated | Collected | Rejected | Expired | Revoked | Override
  action ENUM(
    'Issued', 'Reprinted', 'Validated', 'Collected',
    'Rejected', 'Expired', 'Revoked', 'Override'
  ) NOT NULL,

  -- Free text: the rejection reason, the override reason, the print note.
  detail TEXT NULL,
  actor VARCHAR(100) NOT NULL,

  -- Set only for Override rows: who authorised breaking the rule.
  override_reason TEXT NULL,
  approved_by VARCHAR(100) NULL,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_gpl_pass (pass_id, id),
  INDEX idx_gpl_action (action),
  INDEX idx_gpl_created (created_at),
  CONSTRAINT fk_gpl_pass FOREIGN KEY (pass_id) REFERENCES gate_passes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;