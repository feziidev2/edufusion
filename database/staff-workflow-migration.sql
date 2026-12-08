USE schoollms;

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
