-- School noticeboard: drafts, reviewer approval, publishing, archive and revision history.
-- Publishing writes inbox entries to the existing `notifications` table for the audience.

CREATE TABLE IF NOT EXISTS school_notices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  notice_no VARCHAR(32) NOT NULL,
  title VARCHAR(160) NOT NULL,
  body TEXT NOT NULL,
  category ENUM('Academic', 'Administrative', 'Event', 'Holiday', 'Finance', 'General') NOT NULL DEFAULT 'General',
  priority ENUM('Low', 'Normal', 'High', 'Urgent') NOT NULL DEFAULT 'Normal',
  campus VARCHAR(120) NOT NULL DEFAULT 'All Campuses',
  audience ENUM('Parents', 'Staff', 'Everyone') NOT NULL DEFAULT 'Everyone',
  class_name VARCHAR(60) NOT NULL DEFAULT '',
  visibility ENUM('Restricted', 'Public') NOT NULL DEFAULT 'Restricted',
  privacy_ack TINYINT UNSIGNED NOT NULL DEFAULT 0,
  attachment_link VARCHAR(500) NULL,
  publish_on DATE NOT NULL,
  expires_on DATE NOT NULL,
  notify_inbox TINYINT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('Draft', 'Submitted', 'Approved', 'Published', 'Archived', 'Rejected') NOT NULL DEFAULT 'Draft',
  status_note VARCHAR(255) NOT NULL DEFAULT '',
  revision_no INT UNSIGNED NOT NULL DEFAULT 1,
  submitted_by VARCHAR(120) NULL,
  approved_by VARCHAR(120) NULL,
  published_at DATETIME NULL,
  archived_at DATETIME NULL,
  recipient_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_school_notices_no (notice_no),
  KEY idx_school_notices_status (status, publish_on),
  KEY idx_school_notices_expiry (status, expires_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per action, holding a snapshot of the notice after that action.
CREATE TABLE IF NOT EXISTS school_notice_history (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  notice_id INT UNSIGNED NOT NULL,
  revision_no INT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  status_after VARCHAR(20) NOT NULL,
  title VARCHAR(160) NOT NULL,
  body TEXT NOT NULL,
  actor VARCHAR(120) NOT NULL,
  note VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_school_notice_history_notice (notice_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
