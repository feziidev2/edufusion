-- Notification To Parents: batches of in-app inbox notices sent to linked parent accounts.
-- Each recipient row points at the notifications row it created (the in-app inbox entry).
-- Push is not offered: no device-token registry exists yet.

CREATE TABLE IF NOT EXISTS parent_notification_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(30) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  title VARCHAR(120) NOT NULL,
  body TEXT NOT NULL,
  link_key VARCHAR(40) NOT NULL,
  channels VARCHAR(40) NOT NULL DEFAULT 'InApp',
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pnb_created (created_at)
);

CREATE TABLE IF NOT EXISTS parent_notification_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  parent_name VARCHAR(160) NULL,
  mobile VARCHAR(30) NULL,
  children VARCHAR(500) NULL,
  status ENUM('Scheduled', 'Sent', 'Skipped', 'Failed') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  notification_id BIGINT UNSIGNED NULL,
  sms_status ENUM('Not requested', 'Queued', 'Sent', 'Failed', 'Skipped') NOT NULL DEFAULT 'Not requested',
  sms_detail VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pnr_batch (batch_id),
  CONSTRAINT fk_pnr_batch FOREIGN KEY (batch_id) REFERENCES parent_notification_batches (id) ON DELETE CASCADE
);
