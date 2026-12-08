CREATE TABLE IF NOT EXISTS biometric_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student','Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  campus VARCHAR(100) NOT NULL,
  credential_id VARCHAR(512) NOT NULL,
  public_key BLOB NOT NULL,
  counter BIGINT UNSIGNED NOT NULL DEFAULT 0,
  transports VARCHAR(255) NULL,
  registered_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  UNIQUE KEY uq_biometric_credential (credential_id),
  KEY idx_biometric_person (person_type, person_id, campus)
);

CREATE TABLE IF NOT EXISTS biometric_challenges (
  token CHAR(36) NOT NULL PRIMARY KEY,
  challenge VARCHAR(255) NOT NULL,
  purpose ENUM('Register','Attendance') NOT NULL,
  person_type ENUM('Student','Staff') NULL,
  person_id BIGINT UNSIGNED NULL,
  campus VARCHAR(100) NOT NULL,
  actor_id BIGINT NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  KEY idx_biometric_challenge_expiry (expires_at)
);
