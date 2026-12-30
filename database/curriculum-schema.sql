-- ============================================================
-- Curriculum & Classes module extension
-- Run after classes-schema.sql and subjects-schema.sql.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS curriculum (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  academic_session_id INT UNSIGNED NOT NULL,
  class_id INT UNSIGNED NOT NULL,
  subject_id INT UNSIGNED NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  curriculum_title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_curriculum_session_class_subject_campus (academic_session_id, class_id, subject_id, campus),
  INDEX idx_curriculum_class (class_id),
  INDEX idx_curriculum_subject (subject_id),
  CONSTRAINT fk_curriculum_year FOREIGN KEY (academic_session_id) REFERENCES academic_years (id),
  CONSTRAINT fk_curriculum_class FOREIGN KEY (class_id) REFERENCES classes (id) ON DELETE CASCADE,
  CONSTRAINT fk_curriculum_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS curriculum_topics (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  curriculum_id INT UNSIGNED NOT NULL,
  chapter_number SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  chapter_title VARCHAR(160) NOT NULL,
  topic_title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NULL,
  learning_objectives TEXT NULL,
  estimated_classes SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_curriculum_chapter_topic (curriculum_id, chapter_number, topic_title),
  INDEX idx_topics_curriculum (curriculum_id),
  CONSTRAINT fk_topics_curriculum FOREIGN KEY (curriculum_id) REFERENCES curriculum (id) ON DELETE CASCADE
);

INSERT INTO curriculum (academic_session_id, class_id, subject_id, curriculum_title, description)
SELECT y.id, c.id, s.id, CONCAT(c.name, ' ', s.name, ' Curriculum'), 'Seed curriculum for the active academic session'
FROM academic_years y
JOIN classes c ON c.code = 'G05'
JOIN subjects s ON s.code = 'MATH101'
WHERE y.name IN ('2026 - 2027', '2026-2027')
ON DUPLICATE KEY UPDATE curriculum_title = VALUES(curriculum_title);

INSERT INTO curriculum_topics (curriculum_id, chapter_number, chapter_title, topic_title, learning_objectives, estimated_classes)
SELECT cur.id, seed.chapter_number, seed.chapter_title, seed.topic_title, seed.learning_objectives, seed.estimated_classes
FROM curriculum cur
JOIN classes c ON c.id = cur.class_id AND c.code = 'G05'
JOIN subjects s ON s.id = cur.subject_id AND s.code = 'MATH101'
JOIN (
  SELECT 1 chapter_number, 'Numbers' chapter_title, 'Place value and operations' topic_title, 'Read, compare and operate on whole numbers' learning_objectives, 6 estimated_classes
  UNION ALL SELECT 2, 'Fractions', 'Equivalent fractions', 'Identify, compare and simplify fractions', 7
  UNION ALL SELECT 3, 'Decimals', 'Decimal notation', 'Convert fractions to decimals and solve problems', 6
  UNION ALL SELECT 4, 'Geometry', 'Angles and shapes', 'Classify angles, triangles and quadrilaterals', 5
) seed ON TRUE
ON DUPLICATE KEY UPDATE chapter_title = VALUES(chapter_title);
