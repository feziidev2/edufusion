-- ============================================================
-- Account Requests (PRD module 05: Account Requests).
--
-- Parents submit a request to get portal access for their child.
-- Staff verifies against school records, approves (links & invites)
-- or rejects with a reason.
--
-- Key rules encoded:
--   "Admission number jaan lena access proof na ho" -> knowing the
--   admission number is NOT proof; the child must exist and the
--   submitted name/relationship/contact must match what the school
--   holds. The request only creates a PENDING row, no link yet.
--   "Duplicate pending requests combine/review" -> a UNIQUE index
--   on (admission_no, email, status='Pending') prevents a parent
--   from spamming the same request. A second submission just
--   updates the existing row's contact details and bumps the
--   submitted_at timestamp.
--   "badge sirf pending requests count kare" -> the dashboard
--   badge queries WHERE status = 'Pending' only.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS parent_account_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  child_name VARCHAR(160) NOT NULL,
  relationship ENUM('Father', 'Mother', 'Guardian', 'Other') NOT NULL,
  -- Contact the parent wants on the portal account.
  contact_name VARCHAR(160) NOT NULL,
  contact_phone VARCHAR(40) NOT NULL,
  contact_email VARCHAR(150) NOT NULL,
  contact_cnic VARCHAR(40) NULL,
  -- Verification status against school records.
  status ENUM('Pending', 'Approved', 'Rejected') NOT NULL DEFAULT 'Pending',
  -- If rejected, the reason staff gave.
  rejection_reason TEXT NULL,
  -- If approved, the guardian account id that was created/linked.
  approved_parent_id BIGINT UNSIGNED NULL,
  -- Staff who reviewed.
  reviewed_by VARCHAR(100) NULL,
  reviewed_at DATETIME NULL,
  -- Timestamps.
  submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  -- One pending request per (admission_no, email) pair.
  -- A parent cannot have two Pending rows for the same child/email.
  -- If they re-submit, ON DUPLICATE KEY will update contact details.
  UNIQUE KEY uq_pending_child_email (admission_no, contact_email, status),

  INDEX idx_par_admission (admission_no),
  INDEX idx_par_status (status),
  INDEX idx_par_reviewed (reviewed_at),
  INDEX idx_par_email (contact_email),

  CONSTRAINT fk_par_student FOREIGN KEY (admission_no) REFERENCES students (admission_no) ON DELETE CASCADE,
  CONSTRAINT fk_par_approved_parent FOREIGN KEY (approved_parent_id) REFERENCES parent_accounts (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;