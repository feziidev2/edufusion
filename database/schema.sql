CREATE DATABASE IF NOT EXISTS schoollms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE schoollms;

CREATE TABLE IF NOT EXISTS students (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  grade VARCHAR(32) NOT NULL,
  section VARCHAR(16) NOT NULL,
  gender ENUM('Male', 'Female', 'Other') NOT NULL,
  status ENUM('Active', 'Inactive', 'On Leave', 'Transferred', 'Dropped', 'Alumni') NOT NULL DEFAULT 'Active',
  father_name VARCHAR(160) NULL,
  profile_photo LONGTEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS courses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  grade VARCHAR(32) NOT NULL,
  instructor_name VARCHAR(160) NOT NULL,
  progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('Published', 'Draft', 'Archived') NOT NULL DEFAULT 'Draft',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (progress <= 100)
);

CREATE TABLE IF NOT EXISTS admission_applications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_no VARCHAR(32) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  class_name VARCHAR(32) NOT NULL,
  section_name VARCHAR(16) NOT NULL,
  status ENUM('Draft', 'Submitted', 'Approved', 'Rejected') NOT NULL DEFAULT 'Submitted',
  student_json JSON NOT NULL,
  guardian_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS student_transfer_tc (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  action_type ENUM('Transfer', 'TC') NOT NULL,
  action_date DATE NOT NULL,
  destination_school VARCHAR(180) NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_student_transfer_tc_admission_no (admission_no),
  CONSTRAINT fk_student_transfer_tc_student
    FOREIGN KEY (admission_no) REFERENCES students(admission_no)
    ON DELETE CASCADE
);

INSERT INTO students (admission_no, full_name, grade, section, gender, status)
VALUES
  ('EF2026001', 'Aarav Sharma', 'Grade 6', 'A', 'Male', 'Active'),
  ('EF2026002', 'Ananya Patel', 'Grade 6', 'A', 'Female', 'Active'),
  ('EF2026003', 'Rohan Mehta', 'Grade 7', 'B', 'Male', 'Active')
ON DUPLICATE KEY UPDATE full_name = VALUES(full_name);

INSERT INTO courses (title, grade, instructor_name, progress, status)
VALUES
  ('Mathematics Fundamentals', 'Grade 5', 'Ms. Sarah Wilson', 92, 'Published'),
  ('Science Explorers', 'Grade 5', 'Mr. Alan Chen', 88, 'Published')
ON DUPLICATE KEY UPDATE progress = VALUES(progress);

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin', 'staff') NOT NULL DEFAULT 'admin',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Security posture (Change Password module): reset lifecycle, failed-attempt
  -- lockout and password rotation tracking. The security test suite boots its
  -- scratch database from this file alone, so these live here by design.
  reset_token VARCHAR(64) NULL,
  reset_token_expires_at DATETIME NULL,
  failed_login_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  password_changed_at DATETIME NULL
);

-- Security audit trail for login/logout/revocation events (never stores
-- passwords or tokens). The security test suite boots its scratch database from
-- this file alone, so this lives here by design.
CREATE TABLE IF NOT EXISTS login_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  event ENUM('login', 'logout', 'session_revoke', 'lock') NOT NULL DEFAULT 'login',
  ip VARCHAR(45) NOT NULL DEFAULT '',
  user_agent TEXT NULL,
  result ENUM('success', 'failure', 'suspicious', 'locked') NOT NULL DEFAULT 'success',
  detail VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Seed admin (password: password123). Re-running this file resets the password.
INSERT INTO users (name, email, password_hash, role)
VALUES
  ('Admin User', 'admin@edufusion.edu', '$2b$10$jQbalqNyaHyO.6SUA8k5BeGbKRYNImU4I.2dqJKkAXQgD26YWFJ7O', 'admin')
ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash);
-- ---------------------------------------------------------------------------
-- Parent accounts (PRD module 05: Manage Accounts / guardian portal).
--
-- Kept in the base schema, not only in database/parent-accounts-schema.sql,
-- because the security test suite boots a scratch database from this file
-- alone: a table that only exists in an incremental patch is invisible to it.
--
-- Login lifecycle: `Pending` (invite sent, identity unconfirmed, no password)
-- -> `Verified` (identity confirmed, still no password) -> `Active` (the
-- guardian set their own password). `Suspended` is separate from `Inactive`
-- so a blocked login is distinguishable from one that was never finished.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parent_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(160) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE,
  phone VARCHAR(40) NULL,
  cnic VARCHAR(40) NULL,
  occupation VARCHAR(160) NULL,
  address VARCHAR(255) NULL,
  relationship ENUM('Father', 'Mother', 'Guardian', 'Other') NOT NULL DEFAULT 'Guardian',
  status ENUM('Pending', 'Verified', 'Active', 'Inactive', 'Suspended') NOT NULL DEFAULT 'Pending',
  -- NULL until the guardian sets their own password. There is deliberately no
  -- default and no shared family password.
  password_hash VARCHAR(255) NULL,
  identity_verified TINYINT(1) NOT NULL DEFAULT 0,
  verified_by VARCHAR(100) NULL,
  verified_at DATETIME NULL,
  invited_at DATETIME NULL,
  -- Single-purpose invite token. Cleared the moment it is accepted.
  last_invite_token VARCHAR(64) NULL,
  last_login_at TIMESTAMP NULL,
  family_code VARCHAR(20) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  INDEX idx_parent_family (family_code),
  INDEX idx_parent_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A family groups guardians of the same siblings. The grouping is only a
-- label: every guardian still signs in with their own email and password.
CREATE TABLE IF NOT EXISTS parent_student_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  relation VARCHAR(32) NOT NULL DEFAULT 'Guardian',
  is_primary TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_parent_student (parent_id, admission_no),
  INDEX idx_psl_admission (admission_no),
  CONSTRAINT fk_psl_parent FOREIGN KEY (parent_id) REFERENCES parent_accounts (id) ON DELETE CASCADE,
  CONSTRAINT fk_psl_student FOREIGN KEY (admission_no) REFERENCES students (admission_no) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-child rights. Enforced in SQL by /api/guardian-access, so a guardian
-- only ever receives rows belonging to a child they are both linked to and
-- permitted for.
CREATE TABLE IF NOT EXISTS parent_child_permissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  can_view_fees TINYINT(1) NOT NULL DEFAULT 1,
  can_view_results TINYINT(1) NOT NULL DEFAULT 0,
  can_view_attendance TINYINT(1) NOT NULL DEFAULT 1,
  can_view_documents TINYINT(1) NOT NULL DEFAULT 0,
  note VARCHAR(255) NULL,
  granted_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_parent_child (parent_id, admission_no),
  INDEX idx_perm_admission (admission_no),
  CONSTRAINT fk_perm_parent FOREIGN KEY (parent_id) REFERENCES parent_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Audit trail: every contact edit, identity verification, invite, unlink,
-- permission change, suspension and reactivation lands here.
CREATE TABLE IF NOT EXISTS parent_account_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  admission_no VARCHAR(32) NULL,
  detail TEXT NULL,
  actor VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_pal_parent (parent_id, id),
  INDEX idx_pal_created (created_at),
  CONSTRAINT fk_pal_parent FOREIGN KEY (parent_id) REFERENCES parent_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Departments + staff (PRD module 06).
--
-- Kept in the base schema, not only in database/staff-schema.sql, for the same
-- reason the parent tables are above: staff_card_credentials below has a
-- foreign key to `staff`, and the security suite boots a scratch database from
-- this file alone — a table that only exists in an incremental patch is
-- invisible to it, and the FK then fails with ER_FK_CANNOT_OPEN_PARENT.
--
-- departments is declared first because staff.department_id points at it.
-- ---------------------------------------------------------------------------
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

-- Staff card credentials are independent from biometric or attendance-device
-- mappings. Reissues revoke prior barcodes while preserving their audit trail.
CREATE TABLE IF NOT EXISTS staff_card_saved_setups (
  user_id INT NOT NULL PRIMARY KEY,
  school_name VARCHAR(100) NOT NULL,
  template_name VARCHAR(40) NOT NULL,
  print_layout VARCHAR(40) NOT NULL,
  valid_from DATE NOT NULL,
  valid_until DATE NOT NULL,
  design_id CHAR(36) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_card_print_batches (
  id CHAR(36) NOT NULL PRIMARY KEY,
  template_name VARCHAR(40) NOT NULL,
  print_layout VARCHAR(40) NOT NULL,
  output_type ENUM('PDF','Print') NOT NULL,
  card_count INT UNSIGNED NOT NULL,
  printed_by VARCHAR(120) NOT NULL,
  printed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_card_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  card_id CHAR(36) NOT NULL UNIQUE,
  barcode_code CHAR(18) NULL UNIQUE,
  staff_id INT UNSIGNED NOT NULL,
  valid_from DATE NOT NULL,
  valid_until DATE NOT NULL,
  status ENUM('Active','Revoked','Expired') NOT NULL DEFAULT 'Active',
  batch_id CHAR(36) NOT NULL,
  issued_by VARCHAR(120) NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  revoked_by VARCHAR(120) NULL,
  revoke_reason VARCHAR(255) NULL,
  KEY idx_staff_card_active (staff_id, status),
  KEY idx_staff_card_batch (batch_id),
  CONSTRAINT fk_staff_card_staff FOREIGN KEY (staff_id) REFERENCES staff(id),
  CONSTRAINT fk_staff_card_batch FOREIGN KEY (batch_id) REFERENCES staff_card_print_batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_barcode_attendance_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  card_id CHAR(36) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  device VARCHAR(100) NOT NULL,
  attendance_session VARCHAR(100) NOT NULL,
  event_type ENUM('Arrival','Departure') NOT NULL,
  scanned_at DATETIME(3) NOT NULL,
  scanned_by VARCHAR(120) NOT NULL,
  KEY idx_staff_barcode_day (staff_id, scanned_at),
  KEY idx_staff_barcode_campus (campus, scanned_at),
  CONSTRAINT fk_staff_barcode_staff FOREIGN KEY (staff_id) REFERENCES staff(id),
  CONSTRAINT fk_staff_barcode_card FOREIGN KEY (card_id) REFERENCES staff_card_credentials(card_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Live classes (Learning Management). A scheduled session against a course,
-- a class and a teacher, with its own meeting link and honest status.
CREATE TABLE IF NOT EXISTS live_classes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('class','call') NOT NULL DEFAULT 'class',
  title VARCHAR(160) NOT NULL,
  course_id INT UNSIGNED NULL,
  class_name VARCHAR(80) NOT NULL DEFAULT 'All Classes',
  subject VARCHAR(80) NULL,
  teacher_name VARCHAR(120) NOT NULL,
  teacher_user_id INT UNSIGNED NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  starts_at DATETIME NOT NULL,
  duration_minutes INT UNSIGNED NOT NULL DEFAULT 45,
  meeting_link VARCHAR(500) NULL,
  room_code VARCHAR(12) NULL,
  status ENUM('Scheduled','Live','Completed','Cancelled') NOT NULL DEFAULT 'Scheduled',
  notes VARCHAR(500) NULL,
  created_by VARCHAR(120) NOT NULL,
  created_by_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_live_classes_room (room_code),
  KEY idx_live_classes_starts (starts_at),
  KEY idx_live_classes_status (status),
  KEY idx_live_classes_course (course_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who is in the live room (one row per browser tab that joined).
CREATE TABLE IF NOT EXISTS live_class_participants (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  socket_id VARCHAR(40) NOT NULL,
  user_id INT UNSIGNED NULL,
  student_id INT UNSIGNED NULL,
  name VARCHAR(120) NOT NULL,
  role ENUM('teacher','admin','student') NOT NULL DEFAULT 'student',
  joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  left_at DATETIME NULL,
  UNIQUE KEY uq_live_participant_socket (socket_id),
  KEY idx_live_participants_class (class_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Chat written in the live room, kept for the class history.
CREATE TABLE IF NOT EXISTS live_class_messages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'student',
  body TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_live_messages_class (class_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Students asking to join a live class, and the teacher's answer.
CREATE TABLE IF NOT EXISTS live_class_requests (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NULL,
  requested_by VARCHAR(120) NOT NULL,
  requested_by_role VARCHAR(20) NOT NULL DEFAULT 'teacher',
  request_type ENUM('invite','join','answer') NOT NULL DEFAULT 'invite',
  message VARCHAR(255) NULL,
  status ENUM('Pending','Accepted','Declined') NOT NULL DEFAULT 'Pending',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_live_requests_class (class_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A recording of a live class, kept with the class so it can be watched again.
CREATE TABLE IF NOT EXISTS live_class_recordings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  file_name VARCHAR(160) NOT NULL,
  stored_name VARCHAR(64) NOT NULL,
  mime VARCHAR(80) NOT NULL DEFAULT 'video/mp4',
  size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  duration_seconds INT UNSIGNED NULL,
  recorded_by VARCHAR(120) NOT NULL,
  recorded_by_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_live_recording_file (stored_name),
  KEY idx_live_recordings_class (class_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
