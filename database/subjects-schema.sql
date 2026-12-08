-- ============================================================
-- Subject Management System — migration
-- Run: mysql -u root -p < database/subjects-schema.sql
-- Reuses existing tables: users (teachers = role 'staff'),
-- students (grade/section as strings). Creates subject tables.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS academic_years (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(32) NOT NULL UNIQUE,
  start_date DATE NULL,
  end_date DATE NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subject_groups (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  code VARCHAR(32) NOT NULL UNIQUE,
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subjects (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  code VARCHAR(32) NOT NULL UNIQUE,
  short_name VARCHAR(32) NULL,
  group_id INT UNSIGNED NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'Other',
  subject_type ENUM('Theory', 'Practical', 'Theory + Practical') NOT NULL DEFAULT 'Theory',
  requirement ENUM('Compulsory', 'Elective') NOT NULL DEFAULT 'Compulsory',
  theory_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  practical_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  total_marks SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  passing_marks SMALLINT UNSIGNED NOT NULL DEFAULT 40,
  credit_hours DECIMAL(3, 1) NOT NULL DEFAULT 0,
  weekly_periods SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_subjects_group (group_id),
  INDEX idx_subjects_category (category),
  CONSTRAINT fk_subjects_group FOREIGN KEY (group_id) REFERENCES subject_groups (id) ON DELETE SET NULL
);

-- class/section are string references to students.grade / students.section
CREATE TABLE IF NOT EXISTS class_subjects (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  academic_year_id INT UNSIGNED NOT NULL,
  grade VARCHAR(32) NOT NULL,
  section VARCHAR(16) NOT NULL,
  subject_id INT UNSIGNED NOT NULL,
  teacher_id INT UNSIGNED NULL,
  weekly_periods SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  theory_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  practical_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  total_marks SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  passing_marks SMALLINT UNSIGNED NOT NULL DEFAULT 40,
  requirement ENUM('Compulsory', 'Elective') NOT NULL DEFAULT 'Compulsory',
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_class_subject (academic_year_id, grade, section, subject_id),
  INDEX idx_cs_lookup (grade, section),
  CONSTRAINT fk_cs_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id),
  CONSTRAINT fk_cs_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE CASCADE,
  CONSTRAINT fk_cs_teacher FOREIGN KEY (teacher_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS teacher_subjects (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  academic_year_id INT UNSIGNED NOT NULL,
  teacher_id INT UNSIGNED NOT NULL,
  grade VARCHAR(32) NOT NULL,
  section VARCHAR(16) NOT NULL,
  subject_id INT UNSIGNED NOT NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_teacher_subject (academic_year_id, teacher_id, grade, section, subject_id),
  INDEX idx_ts_teacher (teacher_id),
  CONSTRAINT fk_ts_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id),
  CONSTRAINT fk_ts_teacher FOREIGN KEY (teacher_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_ts_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subject_marks_settings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  subject_id INT UNSIGNED NOT NULL UNIQUE,
  max_marks SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  passing_marks SMALLINT UNSIGNED NOT NULL DEFAULT 40,
  theory_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  practical_marks SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  mid_term SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  final_exam SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  monthly_test SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  quiz SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  assignment SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  practical SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  internal_assessment SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_sms_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE CASCADE
);

-- Seed data (safe re-runs)
INSERT INTO academic_years (name, start_date, end_date)
VALUES ('2026 - 2027', '2026-08-01', '2027-06-30')
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO subject_groups (name, code, description)
VALUES
  ('Science', 'SCI', 'Physics, Chemistry, Biology'),
  ('Computer', 'COMP', 'Computer Science, Web Development'),
  ('Arts', 'ART', 'History, Geography, Civics')
ON DUPLICATE KEY UPDATE name = VALUES(name);

-- Teachers (role 'staff', password: Admin@2026)
INSERT INTO users (name, email, password_hash, role)
VALUES
  ('Ahmed Raza', 'ahmed@edufusion.edu', '$2b$10$C6wtJfn3Tz.eKVRlv09etewnHree8NUgDEPSJ/xihrI79OTL2TqMG', 'staff'),
  ('Sana Khan', 'sana@edufusion.edu', '$2b$10$C6wtJfn3Tz.eKVRlv09etewnHree8NUgDEPSJ/xihrI79OTL2TqMG', 'staff')
ON DUPLICATE KEY UPDATE email = VALUES(email);

INSERT INTO subjects (name, code, short_name, group_id, category, subject_type, requirement, theory_marks, practical_marks, total_marks, passing_marks, credit_hours, weekly_periods, description)
VALUES
  ('Mathematics', 'MATH101', 'Math', (SELECT id FROM subject_groups WHERE code = 'SCI'), 'Mathematics', 'Theory', 'Compulsory', 100, 0, 100, 40, 4.0, 6, 'Core mathematics'),
  ('Physics', 'PHY101', 'Phy', (SELECT id FROM subject_groups WHERE code = 'SCI'), 'Science', 'Theory + Practical', 'Elective', 75, 25, 100, 40, 4.0, 5, 'Physics with lab'),
  ('English Language', 'ENG101', 'Eng', NULL, 'English', 'Theory', 'Compulsory', 100, 0, 100, 40, 3.0, 5, 'Language and grammar'),
  ('Computer Science', 'CS101', 'CS', (SELECT id FROM subject_groups WHERE code = 'COMP'), 'Computer', 'Theory + Practical', 'Elective', 75, 25, 100, 40, 4.0, 5, 'Programming fundamentals'),
  ('History', 'HIS101', 'Hist', (SELECT id FROM subject_groups WHERE code = 'ART'), 'Social Studies', 'Theory', 'Elective', 100, 0, 100, 40, 2.0, 3, 'World and local history')
ON DUPLICATE KEY UPDATE name = VALUES(name);

