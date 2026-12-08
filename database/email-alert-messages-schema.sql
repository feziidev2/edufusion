-- Message To Specific Email: one row per composed email. Status changes only on relay acceptance (Sent)
-- or a relay error (Failed). Queued = held until the email channel is connected. Scheduled rows
-- wait for a dispatcher, which is not part of this release.
CREATE TABLE IF NOT EXISTS email_alert_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  message_no VARCHAR(32) NOT NULL UNIQUE,
  purpose VARCHAR(60) NOT NULL,
  to_email VARCHAR(190) NOT NULL,
  to_name VARCHAR(120) NOT NULL DEFAULT '',
  subject VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  related_record VARCHAR(80) NOT NULL DEFAULT '',
  secure_link VARCHAR(500) NULL,
  send_mode ENUM('Now', 'Scheduled') NOT NULL,
  scheduled_for DATETIME NULL,
  status ENUM('Queued', 'Scheduled', 'Sent', 'Failed') NOT NULL,
  status_note VARCHAR(255) NOT NULL DEFAULT '',
  provider_ref VARCHAR(120) NULL,
  sent_at DATETIME NULL,
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_eam_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
