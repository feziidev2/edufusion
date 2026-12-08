-- ============================================================
-- Admission Requests (PRD module 03) — submitted admission requests
-- from the public admission form / parent portal / walk-in intake,
-- reviewed by the Admission Officer before opening the Admit wizard.
--
-- Run: node scripts/apply-admission-requests.js
-- Safe to re-run (idempotent CREATE IF NOT EXISTS).
-- ============================================================
USE schoollms;

-- One row per submitted request. approval creates a Draft row in
-- `admissions` (application_id links back to it so a retry can never
-- create a second draft — see /api/admission-requests/[id] PATCH).
CREATE TABLE IF NOT EXISTS admission_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_no VARCHAR(32) NOT NULL,
  -- PRD flow: New > Under Review > Assessment Scheduled / Changes Requested
  -- > Approved or Rejected (terminal, reason kept for history).
  status ENUM(
    'New', 'Under Review', 'Assessment Scheduled',
    'Changes Requested', 'Approved', 'Rejected'
  ) NOT NULL DEFAULT 'New',

  -- Requested student
  student_name VARCHAR(160) NOT NULL,
  date_of_birth DATE NULL,
  gender VARCHAR(20) NULL,
  desired_class VARCHAR(60) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  previous_school VARCHAR(180) NULL,

  -- Guardian / contact
  guardian_name VARCHAR(160) NOT NULL,
  guardian_relation VARCHAR(40) NOT NULL DEFAULT 'Guardian',
  guardian_mobile VARCHAR(30) NOT NULL,
  guardian_email VARCHAR(150) NULL,
  address VARCHAR(255) NULL,

  source VARCHAR(40) NOT NULL DEFAULT 'Walk-In',

  -- Review workflow
  reviewer VARCHAR(100) NULL,
  assessment_date DATETIME NULL,
  internal_note TEXT NULL,      -- staff-only notes
  parent_note TEXT NULL,        -- parent-visible message (changes requested / decision)
  decision_reason TEXT NULL,    -- internal decision reason (e.g. rejection)

  -- Set on Approve: the prefilled Draft admission wizard application.
  application_id BIGINT UNSIGNED NULL,
  application_no VARCHAR(32) NULL,

  created_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_admission_requests_no (request_no),
  INDEX idx_admission_requests_status (status),
  INDEX idx_admission_requests_student (student_name),
  INDEX idx_admission_requests_created (created_at),
  CONSTRAINT fk_admission_requests_application
    FOREIGN KEY (application_id) REFERENCES admissions (id)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Audit trail for every status change / note (actor, from -> to, note).
CREATE TABLE IF NOT EXISTS admission_request_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  actor VARCHAR(100) NOT NULL,
  event VARCHAR(60) NOT NULL,
  from_status VARCHAR(32) NULL,
  to_status VARCHAR(32) NULL,
  note TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_admission_request_events_request (request_id),
  CONSTRAINT fk_admission_request_events_request
    FOREIGN KEY (request_id) REFERENCES admission_requests (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Documents attached to a request (public form uploads / staff re-uploads),
-- verified by the officer during review — PRD: "details/documents verify".
-- Files are stored base64 (LONGTEXT) exactly like admission_documents and are
-- only ever served to signed-in staff through the API.
CREATE TABLE IF NOT EXISTS admission_request_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  doc_type VARCHAR(80) NOT NULL DEFAULT 'Other Attachment',
  file_name VARCHAR(255) NULL,
  file_type VARCHAR(100) NULL,
  file_size INT UNSIGNED NOT NULL DEFAULT 0,
  file_data LONGTEXT NULL,
  verification ENUM('Pending', 'Verified', 'Rejected') NOT NULL DEFAULT 'Pending',
  reviewed_by VARCHAR(100) NULL,
  reviewed_at DATETIME NULL,
  review_note VARCHAR(255) NULL,
  uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_admission_request_documents_request (request_id),
  CONSTRAINT fk_admission_request_documents_request
    FOREIGN KEY (request_id) REFERENCES admission_requests (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
