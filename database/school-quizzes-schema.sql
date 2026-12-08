CREATE TABLE IF NOT EXISTS school_quizzes (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(150) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  session_name VARCHAR(100) NOT NULL,
  class_id INT UNSIGNED NOT NULL,
  class_name VARCHAR(100) NOT NULL,
  subject_id INT UNSIGNED NOT NULL,
  subject_name VARCHAR(120) NOT NULL,
  pass_percent TINYINT UNSIGNED NOT NULL,
  duration_minutes SMALLINT UNSIGNED NOT NULL,
  attempt_limit TINYINT UNSIGNED NOT NULL,
  opens_at BIGINT UNSIGNED NOT NULL,
  closes_at BIGINT UNSIGNED NOT NULL,
  release_policy ENUM('manual','after-review') NOT NULL,
  questions JSON NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  created_by_id BIGINT UNSIGNED NOT NULL,
  published_at BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_school_quizzes_campus (campus, id),
  INDEX idx_school_quizzes_owner (created_by_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS school_quiz_access (
  quiz_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (quiz_id, student_id),
  UNIQUE KEY uq_school_quiz_token (token_hash),
  CONSTRAINT fk_school_quiz_access_quiz FOREIGN KEY (quiz_id) REFERENCES school_quizzes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS school_quiz_attempts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quiz_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  attempt_no TINYINT UNSIGNED NOT NULL,
  started_at BIGINT UNSIGNED NOT NULL,
  due_at BIGINT UNSIGNED NOT NULL,
  submitted_at BIGINT UNSIGNED NULL,
  released_at BIGINT UNSIGNED NULL,
  reviewed_by_id BIGINT UNSIGNED NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  answers JSON NOT NULL,
  scores JSON NOT NULL,
  UNIQUE KEY uq_school_quiz_attempt (quiz_id, student_id, attempt_no),
  CONSTRAINT fk_school_quiz_attempt_quiz FOREIGN KEY (quiz_id) REFERENCES school_quizzes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

