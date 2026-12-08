-- Consent-based facial recognition enrollment registry (Module 13).
-- Stores the consent record and who enrolled the person — not the person's
-- biometric template itself. Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS facial_enrollments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student','Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_code VARCHAR(64) NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  consent_ref VARCHAR(120) NOT NULL,
  consent_confirmed TINYINT(1) NOT NULL DEFAULT 1,
  status ENUM('Active','Revoked') NOT NULL DEFAULT 'Active',
  enrolled_by VARCHAR(120) NOT NULL,
  enrolled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  UNIQUE KEY uq_facial_enrollment (person_type, person_id, campus),
  KEY idx_facial_campus (campus, status)
);