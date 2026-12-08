-- ============================================================
-- Student Information (PRD module 04) — student audit trail.
--
-- Run: node scripts/apply-student-information.js
-- Safe to re-run (idempotent CREATE IF NOT EXISTS).
--
-- The PRD requires an audit trail for sensitive student changes and says
-- deactivating a student must preserve history. Neither is possible without a
-- durable log, so every guarded edit (identity fields, status changes,
-- guardian access) writes one row here.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS student_activity_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  -- Student ID is permanent; the row survives deactivation/transfers.
  admission_no VARCHAR(32) NOT NULL,
  -- Which profile tab the change belongs to, so the Activity Log reads in
  -- context rather than as a flat list of column updates.
  category ENUM('Personal', 'Family', 'Enrollment', 'Document', 'Fee', 'Attendance',
                'Result', 'LMS', 'Behavior', 'Transport', 'Status', 'Access') NOT NULL DEFAULT 'Personal',
  event VARCHAR(80) NOT NULL,
  -- Old value / new value, exactly as the PRD audit rule requires. Stored as
  -- text because some columns hold base64 or long notes.
  old_value TEXT NULL,
  new_value TEXT NULL,
  -- Required for guarded edits: identity changes and deactivation cannot be
  -- recorded without a reason.
  reason VARCHAR(500) NULL,
  -- Who approved a sensitive change, when approval is required.
  approved_by VARCHAR(100) NULL,
  actor VARCHAR(100) NOT NULL,
  -- Effective date lets a deactivation take effect in the future without
  -- rewriting today's record.
  effective_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_sal_admission (admission_no, id),
  INDEX idx_sal_category (category),
  INDEX idx_sal_created (created_at),
  CONSTRAINT fk_sal_student FOREIGN KEY (admission_no) REFERENCES students (admission_no)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
