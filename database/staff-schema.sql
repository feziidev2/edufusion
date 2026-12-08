-- ============================================================
-- Staff Management (PRD module 06) — departments + staff
-- Run: mysql -u root -p < database/staff-schema.sql
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS departments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  code VARCHAR(30) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  head VARCHAR(120) NULL,
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Archived') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_departments_code_campus (code, campus)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id VARCHAR(20) NOT NULL,
  current_barcode_code CHAR(18) NULL UNIQUE,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NULL,
  dob DATE NULL,
  gender ENUM('Male', 'Female', 'Other') NULL,
  cnic VARCHAR(30) NULL,
  mobile VARCHAR(30) NOT NULL,
  email VARCHAR(120) NULL,
  address VARCHAR(255) NULL,
  emergency_contact VARCHAR(120) NULL,
  joining_date DATE NOT NULL,
  department_id INT UNSIGNED NULL,
  designation VARCHAR(100) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  employment_type ENUM('Full-Time', 'Part-Time', 'Contract', 'Visiting') NOT NULL DEFAULT 'Full-Time',
  shift ENUM('Morning', 'Evening', 'Night') NOT NULL DEFAULT 'Morning',
  qualification VARCHAR(120) NULL,
  experience VARCHAR(120) NULL,
  reporting_manager VARCHAR(120) NULL,
  status ENUM('Probation', 'Active', 'On Leave', 'Resigned', 'Terminated') NOT NULL DEFAULT 'Probation',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_staff_employee_id (employee_id),
  KEY idx_staff_department (department_id),
  CONSTRAINT fk_staff_department FOREIGN KEY (department_id) REFERENCES departments (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Workflow and profile fields stay separate from the directory row so the
-- staff list never has to expose HR-only information.
CREATE TABLE IF NOT EXISTS staff_profiles (
  staff_id INT UNSIGNED NOT NULL PRIMARY KEY,
  photo_data MEDIUMTEXT NULL,
  status_effective_date DATE NULL,
  exit_date DATE NULL,
  exit_reason VARCHAR(500) NULL,
  verification_status ENUM('Draft', 'HR Verified', 'Admin Approved') NOT NULL DEFAULT 'Draft',
  verified_at DATETIME NULL,
  verified_by VARCHAR(120) NULL,
  approved_at DATETIME NULL,
  approved_by VARCHAR(120) NULL,
  account_status ENUM('Not Invited', 'Invite Pending', 'Active', 'Revoked') NOT NULL DEFAULT 'Not Invited',
  role_name VARCHAR(80) NOT NULL DEFAULT 'Staff',
  invite_sent_at DATETIME NULL,
  access_revoked_at DATETIME NULL,
  final_settlement_status ENUM('Not Required', 'Pending', 'In Progress', 'Settled') NOT NULL DEFAULT 'Not Required',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_staff_profiles_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_private_details (
  staff_id INT UNSIGNED NOT NULL PRIMARY KEY,
  salary_structure VARCHAR(120) NULL,
  basic_salary DECIMAL(12,2) NULL,
  leave_policy VARCHAR(160) NULL,
  bank_name VARCHAR(120) NULL,
  account_title VARCHAR(120) NULL,
  iban VARCHAR(80) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_staff_private_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_documents (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  document_name VARCHAR(160) NOT NULL,
  document_type VARCHAR(60) NOT NULL,
  file_reference VARCHAR(500) NULL,
  verification_status ENUM('Pending', 'Verified', 'Rejected') NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff_documents_staff (staff_id),
  CONSTRAINT fk_staff_documents_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_teaching_assignments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  class_name VARCHAR(100) NOT NULL,
  section_name VARCHAR(60) NULL,
  subject_name VARCHAR(120) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff_assignments_staff (staff_id),
  CONSTRAINT fk_staff_assignments_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed departments (safe re-runs)
INSERT INTO departments (name, code, campus, description) VALUES
  ('Administration', 'ADMIN', 'Main Campus', 'School administration and office staff'),
  ('Mathematics', 'MATH', 'Main Campus', 'Mathematics teaching department'),
  ('Science', 'SCI', 'Main Campus', 'Science teaching department'),
  ('English', 'ENG', 'Main Campus', 'English teaching department')
ON DUPLICATE KEY UPDATE name = VALUES(name);
