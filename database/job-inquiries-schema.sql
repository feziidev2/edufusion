-- Job inquiries / CV bank (Staff Management, module 06)
CREATE TABLE IF NOT EXISTS job_applications (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  applicant_no VARCHAR(24) NOT NULL,
  applicant_name VARCHAR(160) NOT NULL,
  phone VARCHAR(30) NULL,
  email VARCHAR(150) NULL,
  position VARCHAR(120) NOT NULL,
  cv_filename VARCHAR(200) NOT NULL,
  cv_mime VARCHAR(100) NOT NULL,
  cv_data MEDIUMBLOB NOT NULL,
  experience VARCHAR(160) NULL,
  qualification VARCHAR(200) NULL,
  source VARCHAR(60) NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  expected_salary DECIMAL(12,2) NULL,
  availability VARCHAR(120) NULL,
  status ENUM('New','Shortlisted','Interview','Selected','Rejected','On Hold','Staff Created') NOT NULL DEFAULT 'New',
  interviewer VARCHAR(120) NULL,
  interview_at DATETIME NULL,
  interview_notes TEXT NULL,
  interview_score DECIMAL(5,2) NULL,
  staff_id INT UNSIGNED NULL,
  archived_at DATETIME NULL,
  created_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_job_application_no (applicant_no),
  KEY idx_job_application_status (status, archived_at),
  KEY idx_job_application_campus (campus),
  CONSTRAINT fk_job_application_staff FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS job_application_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_id INT UNSIGNED NOT NULL,
  event_type VARCHAR(50) NOT NULL,
  from_status VARCHAR(30) NULL,
  to_status VARCHAR(30) NULL,
  note VARCHAR(1000) NULL,
  actor VARCHAR(120) NOT NULL,
  happened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_job_application_events (application_id, happened_at),
  CONSTRAINT fk_job_application_event_application FOREIGN KEY (application_id) REFERENCES job_applications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO school_settings (setting_key, setting_value)
VALUES ('job_cv_retention_months', '24')
ON DUPLICATE KEY UPDATE setting_value = setting_value;
