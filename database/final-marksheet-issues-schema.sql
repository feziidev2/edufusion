CREATE TABLE IF NOT EXISTS exam_final_marksheet_issues (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version INT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  snapshot JSON NOT NULL,
  issued_by_id BIGINT UNSIGNED NOT NULL,
  issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_final_marksheet_result (scheme_id, scheme_version, student_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

