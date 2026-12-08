-- Daily homework diary (Module 28) and its parent SMS delivery.
--
-- A diary is drafted by the class teacher, published to the student/parent feed
-- and can then be pushed to guardians by SMS. Every dispatched message is
-- stored with its real outcome (Sent / Failed / Skipped / Revoked) and its
-- skip reason, so the delivery history never hides anything.

CREATE TABLE IF NOT EXISTS homework_diaries (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  diary_no VARCHAR(32) NOT NULL,
  diary_date DATE NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  section_name VARCHAR(32) NOT NULL,
  subject_name VARCHAR(120) NOT NULL,
  topic VARCHAR(160) NOT NULL,
  classwork TEXT NULL,
  homework TEXT NULL,
  due_date DATE NULL,
  instructions TEXT NULL,
  attachment_name VARCHAR(160) NULL,
  status ENUM('Draft','Published') NOT NULL DEFAULT 'Draft',
  published_at DATETIME NULL,
  revised_at DATETIME NULL,
  revision INT NOT NULL DEFAULT 1,
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_by_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_homework_diary_no (diary_no),
  UNIQUE KEY uq_homework_diary_slot (diary_date, class_name, section_name, subject_name),
  KEY idx_homework_diary_status (status),
  CONSTRAINT fk_homework_diary_author FOREIGN KEY (created_by_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS homework_diary_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  diary_id INT UNSIGNED NOT NULL,
  event VARCHAR(120) NOT NULL,
  actor VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(400) NOT NULL DEFAULT '',
  occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_homework_diary_events (diary_id),
  CONSTRAINT fk_homework_diary_event FOREIGN KEY (diary_id) REFERENCES homework_diaries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS homework_diary_sms_batches (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  batch_no VARCHAR(32) NOT NULL,
  diary_id INT UNSIGNED NOT NULL,
  diary_no VARCHAR(32) NOT NULL,
  scope_name VARCHAR(160) NOT NULL DEFAULT '',
  message_kind ENUM('Summary','Secure link') NOT NULL DEFAULT 'Summary',
  template_body TEXT NOT NULL,
  delivery ENUM('Now','Scheduled') NOT NULL DEFAULT 'Now',
  scheduled_for DATETIME NULL,
  provider VARCHAR(80) NOT NULL DEFAULT '',
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  sent_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  revoked_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_homework_diary_sms_batch_no (batch_no),
  KEY idx_homework_diary_sms_batch_diary (diary_id),
  CONSTRAINT fk_homework_diary_sms_batch FOREIGN KEY (diary_id) REFERENCES homework_diaries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS homework_diary_sms_messages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  batch_id INT UNSIGNED NOT NULL,
  diary_id INT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NULL,
  admission_no VARCHAR(32) NOT NULL DEFAULT '',
  full_name VARCHAR(160) NOT NULL DEFAULT '',
  children VARCHAR(255) NOT NULL DEFAULT '',
  guardian_name VARCHAR(160) NOT NULL DEFAULT '',
  guardian_mobile VARCHAR(30) NOT NULL DEFAULT '',
  body TEXT NULL,
  status ENUM('Queued','Sent','Failed','Skipped','Revoked') NOT NULL DEFAULT 'Queued',
  error TEXT NULL,
  skip_reason VARCHAR(200) NULL,
  token VARCHAR(64) NULL,
  link_expires_at DATETIME NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_homework_diary_sms_message_batch (batch_id),
  KEY idx_homework_diary_sms_message_token (token),
  CONSTRAINT fk_homework_diary_sms_message FOREIGN KEY (batch_id) REFERENCES homework_diary_sms_batches (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
