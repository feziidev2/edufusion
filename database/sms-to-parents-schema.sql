-- SMS to Parents: one batch per send/schedule, one message row per guardian mobile (family-wise dedup).
CREATE TABLE IF NOT EXISTS sms_parent_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(32) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  message_mode ENUM('Family summary', 'Child specific') NOT NULL DEFAULT 'Family summary',
  body TEXT NOT NULL,
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sms_parent_batches_created (created_at)
);

CREATE TABLE IF NOT EXISTS sms_parent_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NULL,
  guardian_name VARCHAR(160) NULL,
  guardian_mobile VARCHAR(30) NULL,
  children VARCHAR(500) NULL,
  rendered_body TEXT NULL,
  status ENUM('Queued', 'Sent', 'Failed', 'Skipped') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  error_text VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sms_parent_messages_batch (batch_id),
  CONSTRAINT fk_sms_parent_messages_batch FOREIGN KEY (batch_id) REFERENCES sms_parent_batches (id) ON DELETE CASCADE
);
