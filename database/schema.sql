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
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Seed admin (password: Admin@2026). Re-running this file resets the password.
INSERT INTO users (name, email, password_hash, role)
VALUES
  ('Admin User', 'admin@edufusion.edu', '$2b$10$C6wtJfn3Tz.eKVRlv09etewnHree8NUgDEPSJ/xihrI79OTL2TqMG', 'admin')
ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash);
