-- ============================================================
-- Admit Student (PRD module 02) â€” 7-step admission wizard with
-- approval + activation workflow, families, fee plan, invoices.
-- Run: mysql -u root -p < database/admit-student-schema.sql
-- Safe to re-run (idempotent CREATE IF NOT EXISTS / seed inserts).
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------
-- School settings (key/value). The wizard and activation logic
-- read these; admin can toggle payment-before-activation.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS school_settings (
  setting_key VARCHAR(60) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(255) NOT NULL DEFAULT '',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO school_settings (setting_key, setting_value) VALUES
  ('payment_before_activation', '0'),
  ('require_birth_certificate', '1'),
  ('manual_roll_number', '0'),
  ('gender_options', 'Male,Female,Other'),
  ('campuses', 'Main Campus'),
  ('admission_due_days', '7'),
  ('fee_exception_permission', 'admin')
ON DUPLICATE KEY UPDATE setting_key = VALUES(setting_key);

-- ------------------------------------------------------------
-- Families: adults grouped so siblings share one family record.
-- parent_accounts.family_code points back here.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS families (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_code VARCHAR(20) NOT NULL UNIQUE,
  family_name VARCHAR(160) NOT NULL,
  primary_contact_name VARCHAR(160) NOT NULL,
  primary_mobile VARCHAR(30) NULL,
  cnic VARCHAR(40) NULL,
  address VARCHAR(255) NULL,
  city VARCHAR(80) NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_families_mobile (primary_mobile),
  INDEX idx_families_cnic (cnic)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Re-run note: ALTER ... ADD COLUMN/INDEX statements are idempotent by intent â€”
-- on re-run pass --force (or ignore error 1060/1061 duplicate column/key).
ALTER TABLE parent_accounts
  ADD COLUMN family_code VARCHAR(20) NULL,
  ADD INDEX idx_parent_accounts_family (family_code);

-- ------------------------------------------------------------
-- Master admission application. One row per student admission,
-- real columns for the wizard steps, status machine per PRD:
-- Draft > Submitted > Under Review > Pending Documents /
-- Changes Requested > Approved Awaiting Payment > Active.
-- Rejected and Withdrawn are terminal (data kept for history).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_no VARCHAR(32) NOT NULL UNIQUE,
  status ENUM(
    'Draft', 'Submitted', 'Under Review', 'Pending Documents',
    'Changes Requested', 'Approved Awaiting Payment', 'Active',
    'Rejected', 'Withdrawn'
  ) NOT NULL DEFAULT 'Draft',

  -- Step 1 â€” Student details
  first_name VARCHAR(80) NOT NULL DEFAULT '',
  last_name VARCHAR(80) NULL,
  full_name VARCHAR(160) NOT NULL DEFAULT '',
  gender VARCHAR(20) NOT NULL DEFAULT '',
  date_of_birth DATE NULL,
  b_form_no VARCHAR(40) NULL,
  nationality VARCHAR(80) NULL,
  birthplace VARCHAR(120) NULL,
  religion VARCHAR(80) NULL,
  blood_group VARCHAR(8) NULL,
  photo LONGTEXT NULL,
  medical_conditions TEXT NULL,
  assistance_notes TEXT NULL,

  -- Step 2 â€” Parents / guardian
  father_name VARCHAR(160) NULL,
  father_cnic VARCHAR(40) NULL,
  father_occupation VARCHAR(120) NULL,
  father_mobile VARCHAR(30) NULL,
  mother_name VARCHAR(160) NULL,
  mother_cnic VARCHAR(40) NULL,
  mother_occupation VARCHAR(120) NULL,
  mother_mobile VARCHAR(30) NULL,
  guardian_name VARCHAR(160) NULL,
  guardian_relationship VARCHAR(40) NULL,
  guardian_mobile VARCHAR(30) NULL,
  guardian_email VARCHAR(150) NULL,
  residential_address VARCHAR(255) NULL,
  city VARCHAR(80) NULL,
  emergency_name VARCHAR(160) NULL,
  emergency_phone VARCHAR(30) NULL,
  primary_contact ENUM('Father', 'Mother', 'Guardian') NOT NULL DEFAULT 'Father',
  sms_alerts TINYINT UNSIGNED NOT NULL DEFAULT 1,
  whatsapp_alerts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  email_alerts TINYINT UNSIGNED NOT NULL DEFAULT 1,
  pickup_authorization TEXT NULL,
  custody_restrictions TEXT NULL,
  family_code VARCHAR(20) NULL,
  family_link_mode ENUM('New', 'Linked') NOT NULL DEFAULT 'New',
  family_verified_by VARCHAR(100) NULL,

  -- Step 3 â€” Academic details
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  session_name VARCHAR(32) NOT NULL DEFAULT '',
  admission_date DATE NULL,
  class_name VARCHAR(60) NOT NULL DEFAULT '',
  section_name VARCHAR(32) NULL,
  shift VARCHAR(20) NULL,
  admission_type ENUM('New', 'Transfer', 'Readmission') NOT NULL DEFAULT 'New',
  previous_school VARCHAR(180) NULL,
  last_completed_class VARCHAR(60) NULL,
  previous_result VARCHAR(255) NULL,
  leaving_certificate_ref VARCHAR(80) NULL,
  admission_source VARCHAR(120) NULL,
  admission_no VARCHAR(32) NULL,
  roll_number VARCHAR(16) NULL,

  -- Step 5 â€” Fee and services (items + discount snapshot)
  fee_plan JSON NULL,
  discount_type VARCHAR(80) NULL,
  discount_value DECIMAL(10, 2) NULL DEFAULT 0,
  discount_reason VARCHAR(255) NULL,
  discount_approved_by VARCHAR(100) NULL,
  discount_expiry DATE NULL,
  due_date DATE NULL,
  transport_opt_in TINYINT UNSIGNED NOT NULL DEFAULT 0,
  transport_route VARCHAR(80) NULL,
  transport_stop VARCHAR(80) NULL,
  transport_fee DECIMAL(10, 2) NULL DEFAULT 0,
  portal_invite TINYINT UNSIGNED NOT NULL DEFAULT 1,
  student_login TINYINT UNSIGNED NOT NULL DEFAULT 0,

  -- Workflow bookkeeping
  submitted_at DATETIME NULL,
  submitted_by VARCHAR(100) NULL,
  reviewed_by VARCHAR(100) NULL,
  reviewed_at DATETIME NULL,
  decision_by VARCHAR(100) NULL,
  decision_at DATETIME NULL,
  decision_reason VARCHAR(255) NULL,
  duplicate_of VARCHAR(32) NULL,
  duplicate_ack_by VARCHAR(100) NULL,
  documents_complete TINYINT UNSIGNED NOT NULL DEFAULT 0,
  approved_at DATETIME NULL,
  activated_at DATETIME NULL,
  activated_by VARCHAR(100) NULL,
  invoice_id BIGINT UNSIGNED NULL,
  invoice_amount DECIMAL(12, 2) NULL DEFAULT 0,
  invoice_status VARCHAR(24) NULL,
  invite_token VARCHAR(64) NULL,
  invite_status ENUM('Not Sent', 'Pending', 'Sent', 'Accepted', 'Failed') NOT NULL DEFAULT 'Not Sent',
  created_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  INDEX idx_admissions_status (status),
  INDEX idx_admissions_class (class_name),
  INDEX idx_admissions_b_form (b_form_no),
  INDEX idx_admissions_full_name (full_name),
  INDEX idx_admissions_family (family_code),
  INDEX idx_admissions_student (admission_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Documents per application. Files are stored base64 (LONGTEXT)
-- like students.profile_photo and served only to signed-in staff
-- through the API â€” never as public static files.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admission_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_id BIGINT UNSIGNED NOT NULL,
  doc_type VARCHAR(80) NOT NULL,
  is_required TINYINT UNSIGNED NOT NULL DEFAULT 0,
  file_name VARCHAR(255) NULL,
  file_type VARCHAR(100) NULL,
  file_size INT UNSIGNED NULL,
  file_data LONGTEXT NULL,
  verification ENUM('Pending', 'Verified', 'Rejected') NOT NULL DEFAULT 'Pending',
  reviewed_by VARCHAR(100) NULL,
  reviewed_at DATETIME NULL,
  review_note VARCHAR(255) NULL,
  exception_reason VARCHAR(255) NULL,
  exception_expiry DATE NULL,
  exception_by VARCHAR(100) NULL,
  uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_admission_documents (admission_id, doc_type),
  CONSTRAINT fk_admission_documents_admission
    FOREIGN KEY (admission_id) REFERENCES admissions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Class fee structure â€” step 5 auto-loads these per class.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_structures (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_name VARCHAR(60) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  session_name VARCHAR(32) NOT NULL DEFAULT '2026 - 2027',
  fee_type VARCHAR(120) NOT NULL,
  amount DECIMAL(10, 2) NOT NULL DEFAULT 0,
  frequency ENUM('One-Time', 'Monthly', 'Annual') NOT NULL DEFAULT 'Monthly',
  refundable TINYINT UNSIGNED NOT NULL DEFAULT 0,
  optional TINYINT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  UNIQUE KEY uq_fee_structures (class_name, campus, session_name, fee_type),
  INDEX idx_fee_structures_class (class_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed structure for every class: admission (one-time), tuition
-- (monthly), annual, security deposit (one-time, refundable).
INSERT INTO fee_structures (class_name, campus, session_name, fee_type, amount, frequency, refundable)
SELECT c.name, 'Main Campus', '2026 - 2027', x.fee_type, x.amount, x.frequency, x.refundable
FROM classes c
JOIN (
  SELECT 'Admission Fee' AS fee_type, 15000.00 AS amount, 'One-Time' AS frequency, 0 AS refundable UNION ALL
  SELECT 'Tuition Fee', 6500.00, 'Monthly', 0 UNION ALL
  SELECT 'Annual Fee', 5000.00, 'Annual', 0 UNION ALL
  SELECT 'Security Deposit', 5000.00, 'One-Time', 1
) x
WHERE NOT EXISTS (
  SELECT 1 FROM fee_structures fs
  WHERE fs.class_name = c.name AND fs.campus = 'Main Campus'
    AND fs.session_name = '2026 - 2027' AND fs.fee_type = x.fee_type
);

-- ------------------------------------------------------------
-- Invoices created on approval/activation + their line items
-- and payments. Security deposit keeps refundable = 1 so it is
-- never counted as tuition revenue in reports.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fee_invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_no VARCHAR(32) NOT NULL UNIQUE,
  admission_no VARCHAR(32) NULL,
  student_name VARCHAR(160) NOT NULL,
  class_name VARCHAR(60) NULL,
  session_name VARCHAR(32) NULL,
  campus VARCHAR(100) NULL,
  issue_date DATE NOT NULL,
  due_date DATE NULL,
  subtotal DECIMAL(12, 2) NOT NULL DEFAULT 0,
  discount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  total DECIMAL(12, 2) NOT NULL DEFAULT 0,
  paid_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  status ENUM('Unpaid', 'Partially Paid', 'Paid', 'Void') NOT NULL DEFAULT 'Unpaid',
  notes VARCHAR(255) NULL,
  created_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_fee_invoices_student (admission_no),
  INDEX idx_fee_invoices_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fee_invoice_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  fee_type VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  amount DECIMAL(10, 2) NOT NULL DEFAULT 0,
  refundable TINYINT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uq_fee_invoice_items (invoice_id, fee_type),
  CONSTRAINT fk_fee_invoice_items_invoice
    FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fee_payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(10, 2) NOT NULL,
  method ENUM('Cash', 'Bank Transfer', 'Card', 'Cheque', 'Online') NOT NULL DEFAULT 'Cash',
  reference VARCHAR(80) NULL,
  received_by VARCHAR(100) NULL,
  received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_fee_payments_invoice
    FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Session enrollment created on activation. Section rosters,
-- attendance lists and LMS enrollments read from this table.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS student_enrollments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  section_name VARCHAR(32) NOT NULL,
  section_id INT UNSIGNED NULL,
  roll_number VARCHAR(16) NULL,
  campus VARCHAR(100) NULL,
  shift VARCHAR(20) NULL,
  status ENUM('Active', 'Completed', 'Transferred', 'Withdrawn') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_student_enrollments (admission_no, session_name),
  INDEX idx_student_enrollments_section (section_id),
  CONSTRAINT fk_student_enrollments_student
    FOREIGN KEY (admission_no) REFERENCES students (admission_no) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Secure portal activation invites. A random token link is the
-- handover â€” never a plain-text password over SMS.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portal_invites (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token VARCHAR(64) NOT NULL UNIQUE,
  purpose ENUM('Parent Portal', 'Student Login') NOT NULL DEFAULT 'Parent Portal',
  admission_no VARCHAR(32) NULL,
  email VARCHAR(150) NULL,
  status ENUM('Pending', 'Sent', 'Accepted', 'Failed') NOT NULL DEFAULT 'Pending',
  note VARCHAR(255) NULL,
  expires_at DATETIME NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_portal_invites_student (admission_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Extended student profile columns written on activation.
-- Existing screens SELECT named columns so this is additive.
-- ------------------------------------------------------------
ALTER TABLE students
  ADD COLUMN date_of_birth DATE NULL,
  ADD COLUMN birth_certificate_no VARCHAR(40) NULL,
  ADD COLUMN blood_group VARCHAR(8) NULL,
  ADD COLUMN nationality VARCHAR(80) NULL,
  ADD COLUMN religion VARCHAR(80) NULL,
  ADD COLUMN medical_conditions TEXT NULL,
  ADD COLUMN assistance_notes TEXT NULL,
  ADD COLUMN campus VARCHAR(100) NULL,
  ADD COLUMN admission_date DATE NULL,
  ADD COLUMN admission_type VARCHAR(32) NULL,
  ADD COLUMN previous_school VARCHAR(180) NULL,
  ADD COLUMN roll_number VARCHAR(16) NULL,
  ADD COLUMN family_code VARCHAR(20) NULL,
  ADD COLUMN guardian_name VARCHAR(160) NULL,
  ADD COLUMN guardian_mobile VARCHAR(30) NULL,
  ADD COLUMN address VARCHAR(255) NULL,
  ADD COLUMN city VARCHAR(80) NULL,
  ADD COLUMN primary_guardian_id BIGINT UNSIGNED NULL,
  ADD INDEX idx_students_family (family_code);
