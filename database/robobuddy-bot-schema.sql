-- RoboBuddy WhatsApp Bot: one row per conversation turn. Rows with support_no are handovers to staff.
-- Staff replies to a handover are stored on the same row (staff_reply / staff_delivery).
CREATE TABLE IF NOT EXISTS robobuddy_conversations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  conv_no VARCHAR(32) NOT NULL UNIQUE,
  from_mobile VARCHAR(40) NOT NULL,
  guardian_id BIGINT UNSIGNED NULL,
  guardian_name VARCHAR(160) NOT NULL DEFAULT '',
  admission_no VARCHAR(32) NULL,
  child_name VARCHAR(160) NOT NULL DEFAULT '',
  inbound_text TEXT NOT NULL,
  intent VARCHAR(32) NOT NULL,
  outcome ENUM('Answered', 'Verification required', 'Not permitted', 'Handed over') NOT NULL,
  reply_text TEXT NOT NULL,
  delivery ENUM('Queued', 'Sent', 'Failed') NOT NULL DEFAULT 'Queued',
  delivery_note VARCHAR(255) NULL,
  support_no VARCHAR(32) NULL UNIQUE,
  support_status ENUM('Open', 'Resolved') NULL,
  staff_reply TEXT NULL,
  staff_delivery ENUM('Queued', 'Sent', 'Failed') NULL,
  staff_note VARCHAR(255) NULL,
  resolved_by VARCHAR(120) NULL,
  resolved_at DATETIME NULL,
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rb_created (created_at),
  INDEX idx_rb_support (support_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
