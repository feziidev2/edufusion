-- Staff certificates (Certification module 27)
-- Employment / Experience / Service certificates with a full trail:
--   Draft -> Verified -> Approved -> Issued -> (Revoked) -> Replaced
-- Salary figures are frozen into the snapshot only for authorized certificate
-- types, so an issued document can be reproduced as it was signed.

CREATE TABLE IF NOT EXISTS staff_certificates (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  staff_id INT UNSIGNED NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  certificate_type ENUM('Employment','Experience','Service') NOT NULL,
  template ENUM('Classic','Formal') NOT NULL DEFAULT 'Classic',
  issue_date DATE NOT NULL,
  purpose VARCHAR(180) NOT NULL DEFAULT '',
  remarks VARCHAR(750) NOT NULL DEFAULT '',
  signatory_key VARCHAR(40) NOT NULL,
  include_salary TINYINT(1) NOT NULL DEFAULT 0,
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
  UNIQUE KEY uq_staff_certificate_no (certificate_no),
  KEY idx_staff_certificate_staff (staff_id),
  KEY idx_staff_certificate_status (status),
  CONSTRAINT fk_staff_certificate_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE,
  CONSTRAINT fk_staff_certificate_replaces FOREIGN KEY (replaces_id) REFERENCES staff_certificates (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_certificate_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  certificate_id INT UNSIGNED NOT NULL,
  event VARCHAR(120) NOT NULL,
  actor VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(400) NOT NULL DEFAULT '',
  occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_staff_certificate_events (certificate_id),
  CONSTRAINT fk_staff_certificate_event_certificate
    FOREIGN KEY (certificate_id) REFERENCES staff_certificates (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
