-- Student certificates (Certification module 27, student side)
-- Required by /api/certification/student-certificates and the shared public
-- verification endpoint /api/certification/verify.

CREATE TABLE IF NOT EXISTS student_certificates (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_id BIGINT UNSIGNED NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  certificate_type ENUM('Bonafide','Character','Leaving','Achievement') NOT NULL,
  template ENUM('Classic','Formal') NOT NULL DEFAULT 'Classic',
  issue_date DATE NOT NULL,
  purpose VARCHAR(180) NOT NULL DEFAULT '',
  remarks VARCHAR(750) NOT NULL DEFAULT '',
  signatory_key VARCHAR(40) NOT NULL,
  status ENUM('Draft','Verified','Approved','Issued','Revoked') NOT NULL DEFAULT 'Draft',
  certificate_no VARCHAR(40) NULL,
  verification_code VARCHAR(64) NULL,
  replaces_id INT UNSIGNED NULL,
  revision INT NOT NULL DEFAULT 1,
  snapshot JSON NULL,
  created_by_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_student_certificate_no (certificate_no),
  KEY idx_student_certificate_student (student_id),
  KEY idx_student_certificate_status (status),
  CONSTRAINT fk_student_certificate_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE,
  CONSTRAINT fk_student_certificate_replaces FOREIGN KEY (replaces_id) REFERENCES student_certificates (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS student_certificate_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  certificate_id INT UNSIGNED NOT NULL,
  event VARCHAR(120) NOT NULL,
  actor VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(400) NOT NULL DEFAULT '',
  occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_student_certificate_events (certificate_id),
  CONSTRAINT fk_student_certificate_event_certificate
    FOREIGN KEY (certificate_id) REFERENCES student_certificates (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
