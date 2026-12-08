-- Notification To Staff: batches of in-app inbox notices sent to staff members.
-- Inbox entries are keyed by the login user, so a staff member receives a notice only
-- when a login account with the same email exists (users.email = staff.email).
-- Staff without an account are recorded as Skipped with that reason.

CREATE TABLE IF NOT EXISTS staff_notification_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(30) NOT NULL UNIQUE,
  campus VARCHAR(100) NULL,
  department VARCHAR(120) NULL,
  designation VARCHAR(100) NULL,
  title VARCHAR(120) NOT NULL,
  body TEXT NOT NULL,
  link_key VARCHAR(40) NOT NULL,
  channels VARCHAR(40) NOT NULL DEFAULT 'InApp',
  delivery ENUM('Now', 'Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_snb_created (created_at)
);

CREATE TABLE IF NOT EXISTS staff_notification_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NULL,
  staff_name VARCHAR(160) NULL,
  mobile VARCHAR(30) NULL,
  designation VARCHAR(100) NULL,
  status ENUM('Scheduled', 'Sent', 'Skipped') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  notification_id BIGINT UNSIGNED NULL,
  sms_status ENUM('Not requested', 'Queued', 'Sent', 'Failed', 'Skipped') NOT NULL DEFAULT 'Not requested',
  sms_detail VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_snr_batch (batch_id),
  CONSTRAINT fk_snr_batch FOREIGN KEY (batch_id) REFERENCES staff_notification_batches (id) ON DELETE CASCADE
);
