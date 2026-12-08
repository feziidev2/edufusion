CREATE TABLE IF NOT EXISTS parent_complaints (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  complaint_no VARCHAR(30) NULL UNIQUE,
  parent_name VARCHAR(160) NOT NULL,
  child_label VARCHAR(160) NULL,
  campus VARCHAR(100) NOT NULL,
  category ENUM('Academic','Transport','Fees','Facilities','Student Welfare','Other') NOT NULL,
  subject VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  priority ENUM('Low','Medium','High','Urgent') NOT NULL DEFAULT 'Medium',
  status ENUM('Open','In Progress','Resolved','Closed','Reopened') NOT NULL DEFAULT 'Open',
  owner_staff_id INT UNSIGNED NULL,
  confidential TINYINT(1) NOT NULL DEFAULT 0,
  due_at DATETIME NOT NULL,
  archived_at DATETIME NULL,
  escalated_task_id BIGINT UNSIGNED NULL,
  created_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_complaints_queue (campus,archived_at,status,due_at),
  KEY idx_complaints_owner (owner_staff_id,status),
  CONSTRAINT fk_complaint_owner FOREIGN KEY (owner_staff_id) REFERENCES staff(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS parent_complaint_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  complaint_id BIGINT UNSIGNED NOT NULL,
  visibility ENUM('Parent','Internal') NOT NULL,
  body TEXT NOT NULL,
  author_user_id INT UNSIGNED NOT NULL,
  author_name VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_complaint_messages (complaint_id,created_at),
  CONSTRAINT fk_complaint_message FOREIGN KEY (complaint_id) REFERENCES parent_complaints(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS parent_complaint_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  complaint_id BIGINT UNSIGNED NOT NULL,
  message_id BIGINT UNSIGNED NULL,
  filename VARCHAR(200) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  byte_size INT UNSIGNED NOT NULL,
  file_data MEDIUMBLOB NOT NULL,
  uploaded_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_complaint_attachments (complaint_id),
  CONSTRAINT fk_complaint_attachment FOREIGN KEY (complaint_id) REFERENCES parent_complaints(id),
  CONSTRAINT fk_complaint_attachment_message FOREIGN KEY (message_id) REFERENCES parent_complaint_messages(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS parent_complaint_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  complaint_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  old_value VARCHAR(500) NULL,
  new_value VARCHAR(500) NULL,
  reason VARCHAR(500) NULL,
  actor VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_complaint_events (complaint_id,created_at),
  CONSTRAINT fk_complaint_event FOREIGN KEY (complaint_id) REFERENCES parent_complaints(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
