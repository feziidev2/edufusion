CREATE TABLE IF NOT EXISTS section_management (
  section_id INT UNSIGNED NOT NULL PRIMARY KEY,
  session_name VARCHAR(32) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  shift_name VARCHAR(20) NOT NULL DEFAULT 'Morning',
  teacher_staff_id INT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_section_management_section FOREIGN KEY (section_id) REFERENCES sections (id) ON DELETE CASCADE,
  CONSTRAINT fk_section_management_staff FOREIGN KEY (teacher_staff_id) REFERENCES staff (id) ON DELETE SET NULL,
  INDEX idx_section_management_campus_session (campus, session_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS section_student_changes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  old_section VARCHAR(32) NOT NULL,
  new_section VARCHAR(32) NOT NULL,
  session_name VARCHAR(32) NULL,
  actor VARCHAR(160) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_section_student_changes_student (admission_no, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
