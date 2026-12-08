-- Audit trail for SMS to a specific number. One row per attempt, including blocked ones.
CREATE TABLE IF NOT EXISTS sms_direct_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  country_code VARCHAR(6) NOT NULL,
  recipient VARCHAR(20) NOT NULL,
  purpose VARCHAR(160) NOT NULL,
  permission_confirmed TINYINT(1) NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  segments INT UNSIGNED NOT NULL DEFAULT 1,
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  status ENUM('Queued', 'Sent', 'Failed', 'Blocked') NOT NULL,
  block_reason VARCHAR(255) NULL,
  error_text VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sms_direct_recipient_created (recipient, created_at),
  INDEX idx_sms_direct_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
