-- WhatsApp Message To Parents: one batch per send/schedule, one row per guardian mobile (family-wise dedup).
CREATE TABLE IF NOT EXISTS wa_parent_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(32) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  template_name VARCHAR(80) NOT NULL DEFAULT 'custom_message',
  body TEXT NOT NULL,
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  provider VARCHAR(100) NULL,
  created_by VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wa_parent_batches_created (created_at)
);

CREATE TABLE IF NOT EXISTS wa_parent_messages (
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
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wa_parent_messages_batch (batch_id),
  CONSTRAINT fk_wa_parent_messages_batch FOREIGN KEY (batch_id) REFERENCES wa_parent_batches (id) ON DELETE CASCADE
);
