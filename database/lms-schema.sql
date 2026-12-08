-- Learning Management System (Module 29) — courses, lessons, enrolment and progress.
--
-- The LMS keeps its own tables so the seeding-oriented `courses` table used by
-- the curriculum screens stays untouched. Completion is derived from graded
-- lesson progress: opening a video never marks a lesson complete unless the
-- course policy requires every lesson.

CREATE TABLE IF NOT EXISTS lms_courses (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  course_code VARCHAR(32) NOT NULL,
  title VARCHAR(180) NOT NULL,
  summary VARCHAR(400) NOT NULL DEFAULT '',
  class_name VARCHAR(60) NOT NULL DEFAULT '',
  teacher_name VARCHAR(120) NOT NULL DEFAULT '',
  require_all_lessons TINYINT(1) NOT NULL DEFAULT 1,
  status ENUM('Draft','Published','Archived') NOT NULL DEFAULT 'Draft',
  version INT UNSIGNED NOT NULL DEFAULT 1,
  published_at DATETIME NULL,
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_by_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lms_course_code (course_code),
  KEY idx_lms_course_status (status),
  CONSTRAINT fk_lms_course_author FOREIGN KEY (created_by_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lms_lessons (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  course_id INT UNSIGNED NOT NULL,
  sequence_no INT UNSIGNED NOT NULL DEFAULT 1,
  title VARCHAR(180) NOT NULL,
  lesson_type ENUM('Text','Video','File','Link','Quiz') NOT NULL DEFAULT 'Text',
  content TEXT NULL,
  duration_minutes INT UNSIGNED NOT NULL DEFAULT 0,
  release_date DATE NULL,
  status ENUM('Draft','Published') NOT NULL DEFAULT 'Draft',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_lms_lesson_course (course_id),
  CONSTRAINT fk_lms_lesson_course FOREIGN KEY (course_id) REFERENCES lms_courses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lms_enrollments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  course_id INT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL DEFAULT '',
  student_name VARCHAR(160) NOT NULL DEFAULT '',
  status ENUM('Active','Completed','Withdrawn') NOT NULL DEFAULT 'Active',
  progress_pct INT UNSIGNED NOT NULL DEFAULT 0,
  enrolled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lms_enrollment (course_id, student_id),
  KEY idx_lms_enrollment_course (course_id),
  CONSTRAINT fk_lms_enrollment_course FOREIGN KEY (course_id) REFERENCES lms_courses (id) ON DELETE CASCADE,
  CONSTRAINT fk_lms_enrollment_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lms_lesson_progress (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  enrollment_id INT UNSIGNED NOT NULL,
  lesson_id INT UNSIGNED NOT NULL,
  status ENUM('Started','Completed') NOT NULL DEFAULT 'Started',
  opened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lms_lesson_progress (enrollment_id, lesson_id),
  KEY idx_lms_progress_lesson (lesson_id),
  CONSTRAINT fk_lms_progress_enrollment FOREIGN KEY (enrollment_id) REFERENCES lms_enrollments (id) ON DELETE CASCADE,
  CONSTRAINT fk_lms_progress_lesson FOREIGN KEY (lesson_id) REFERENCES lms_lessons (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lms_course_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  course_id INT UNSIGNED NOT NULL,
  event VARCHAR(120) NOT NULL,
  actor VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(400) NOT NULL DEFAULT '',
  occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_lms_course_events (course_id),
  CONSTRAINT fk_lms_course_event FOREIGN KEY (course_id) REFERENCES lms_courses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
