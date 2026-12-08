CREATE TABLE IF NOT EXISTS attendance_award_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student','Staff') NOT NULL,
  campus VARCHAR(100) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  scope_name VARCHAR(160) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  threshold DECIMAL(5,2) NOT NULL,
  late_treatment ENUM('Present','Absent') NOT NULL,
  leave_treatment ENUM('Exclude','Absent') NOT NULL,
  review_note VARCHAR(1000) NOT NULL,
  results_json JSON NOT NULL,
  fingerprint CHAR(64) NOT NULL,
  approved_by VARCHAR(120) NOT NULL,
  approved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_award_run_scope (campus,person_type,period_start,period_end)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendance_award_certificates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  certificate_no VARCHAR(40) NOT NULL UNIQUE,
  run_id BIGINT UNSIGNED NOT NULL,
  person_type ENUM('Student','Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_code VARCHAR(40) NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  scope_name VARCHAR(160) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  attendance_percent DECIMAL(5,2) NOT NULL,
  issued_by VARCHAR(120) NOT NULL,
  issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_attendance_award (person_type,person_id,period_start,period_end),
  CONSTRAINT fk_attendance_award_run FOREIGN KEY (run_id) REFERENCES attendance_award_runs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
