CREATE TABLE IF NOT EXISTS sms_staff_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(32) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  department_name VARCHAR(120) NULL,
  designation VARCHAR(100) NULL,
  body TEXT NOT NULL,
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sms_staff_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  staff_id BIGINT UNSIGNED NULL,
  staff_name VARCHAR(160) NULL,
  staff_mobile VARCHAR(30) NULL,
  designation VARCHAR(100) NULL,
  rendered_body TEXT NULL,
  status ENUM('Queued', 'Sent', 'Failed', 'Skipped') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  error_text VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sms_staff_messages_batch (batch_id),
  CONSTRAINT fk_sms_staff_messages_batch FOREIGN KEY (batch_id) REFERENCES sms_staff_batches (id) ON DELETE CASCADE
);
