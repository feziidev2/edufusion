-- WhatsApp Message To Staff: one batch per send/schedule, one row per staff mobile (dedup per number).
CREATE TABLE IF NOT EXISTS wa_staff_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(32) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  department VARCHAR(120) NULL,
  designation VARCHAR(100) NULL,
  template_name VARCHAR(80) NOT NULL DEFAULT 'custom_message',
  body TEXT NOT NULL,
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  provider VARCHAR(100) NULL,
  created_by VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wa_staff_batches_created (created_at)
);

CREATE TABLE IF NOT EXISTS wa_staff_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NULL,
  staff_name VARCHAR(160) NULL,
  mobile VARCHAR(30) NULL,
  designation VARCHAR(100) NULL,
  rendered_body TEXT NULL,
  status ENUM('Queued', 'Sent', 'Failed', 'Skipped') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  error_text VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wa_staff_messages_batch (batch_id),
  CONSTRAINT fk_wa_staff_messages_batch FOREIGN KEY (batch_id) REFERENCES wa_staff_batches (id) ON DELETE CASCADE
);
