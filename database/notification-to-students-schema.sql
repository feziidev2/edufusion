-- Notification To Students: batches of notices addressed to students.
-- Students have no login accounts in this app, so each notice is delivered to the
-- in-app inbox of the student's active guardian account and (optionally) SMS to the
-- guardian mobile. Each recipient row records the student, the guardian reached and
-- the notifications row it created. Push is not offered: no device-token registry exists.

CREATE TABLE IF NOT EXISTS student_notification_batches (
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
  INDEX idx_snb_created (created_at)
);

CREATE TABLE IF NOT EXISTS student_notification_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(40) NOT NULL,
  student_name VARCHAR(160) NULL,
  class_label VARCHAR(100) NULL,
  parent_id BIGINT UNSIGNED NULL,
  guardian_name VARCHAR(160) NULL,
  mobile VARCHAR(30) NULL,
  status ENUM('Scheduled', 'Sent', 'Skipped', 'Failed') NOT NULL,
  skip_reason VARCHAR(255) NULL,
  notification_id BIGINT UNSIGNED NULL,
  sms_status ENUM('Not requested', 'Queued', 'Sent', 'Failed', 'Skipped') NOT NULL DEFAULT 'Not requested',
  sms_detail VARCHAR(255) NULL,
  provider_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_snr_batch (batch_id),
  CONSTRAINT fk_stu_nr_batch FOREIGN KEY (batch_id) REFERENCES student_notification_batches (id) ON DELETE CASCADE
);
