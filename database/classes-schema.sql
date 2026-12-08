-- ============================================================
-- Classes & Sections Management — migration
-- Run: mysql -u root -p < database/classes-schema.sql
-- Reuses existing: users (class teacher = role 'staff'),
-- students (grade/section strings) for live student counts.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS classes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  code VARCHAR(32) NOT NULL UNIQUE,
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  management_details JSON NULL,
  archived_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sections (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  name VARCHAR(32) NOT NULL,
  code VARCHAR(32) NOT NULL,
  class_teacher_id INT UNSIGNED NULL,
  room_number VARCHAR(32) NULL,
  student_capacity SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_section_class_code (class_id, code),
  UNIQUE KEY uq_section_class_name (class_id, name),
  INDEX idx_sections_class (class_id),
  CONSTRAINT fk_sections_class FOREIGN KEY (class_id) REFERENCES classes (id) ON DELETE CASCADE,
  CONSTRAINT fk_sections_teacher FOREIGN KEY (class_teacher_id) REFERENCES users (id) ON DELETE SET NULL
);

-- Seed classes (names match students.grade so live student counts work)
INSERT INTO classes (name, code, description)
VALUES
  ('Playgroup', 'PG', 'Early years'),
  ('Nursery', 'NUR', 'Early years'),
  ('Kindergarten', 'KG', 'Early years'),
  ('Grade 1', 'G01', 'Primary'),
  ('Grade 2', 'G02', 'Primary'),
  ('Grade 3', 'G03', 'Primary'),
  ('Grade 4', 'G04', 'Primary'),
  ('Grade 5', 'G05', 'Primary'),
  ('Grade 6', 'G06', 'Middle'),
  ('Grade 7', 'G07', 'Middle'),
  ('Grade 8', 'G08', 'Middle'),
  ('Grade 9', 'G09', 'High'),
  ('Grade 10', 'G10', 'High'),
  ('Grade 11', 'G11', 'Higher Secondary'),
  ('Grade 12', 'G12', 'Higher Secondary')
ON DUPLICATE KEY UPDATE name = VALUES(name);

-- Seed sections for classes that have students (teacher: Ahmed Raza id 2 / Sana Khan id 3)
INSERT INTO sections (class_id, name, code, class_teacher_id, room_number, student_capacity)
SELECT c.id, s.name, CONCAT(c.code, '-', s.name), COALESCE(t.id, NULL), CONCAT('R-', c.code, '-', s.name), 35
FROM classes c
JOIN (SELECT 'A' AS name UNION SELECT 'B' UNION SELECT 'C') s
LEFT JOIN users t ON t.name = 'Ahmed Raza'
WHERE c.name IN ('Grade 5', 'Grade 6', 'Grade 7')
ON DUPLICATE KEY UPDATE room_number = VALUES(room_number);

-- Sections for every remaining class (bulk admissions and class management
-- expect an A/B/C section per class). Idempotent: skips classes that already
-- have sections.
INSERT INTO sections (class_id, name, code, room_number, student_capacity)
SELECT c.id, s.name, CONCAT(c.code, '-', s.name), CONCAT('R-', c.code, '-', s.name), 35
FROM classes c
JOIN (SELECT 'A' AS name UNION SELECT 'B' UNION SELECT 'C') s
WHERE c.status = 'Active'
  AND NOT EXISTS (SELECT 1 FROM sections ex WHERE ex.class_id = c.id)
ON DUPLICATE KEY UPDATE room_number = VALUES(room_number);
