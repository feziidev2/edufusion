-- Secure student ID-card credentials and immutable print history.
CREATE TABLE IF NOT EXISTS student_card_print_batches (
  id CHAR(36) NOT NULL PRIMARY KEY,
  session_name VARCHAR(32) NOT NULL,
  template_name VARCHAR(40) NOT NULL,
  print_layout VARCHAR(40) NOT NULL,
  output_type ENUM('PDF','Print') NOT NULL,
  card_count INT UNSIGNED NOT NULL,
  printed_by VARCHAR(120) NOT NULL,
  printed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS student_card_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  card_id CHAR(36) NOT NULL UNIQUE,
  admission_no VARCHAR(32) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  expires_on DATE NOT NULL,
  status ENUM('Active','Revoked','Expired') NOT NULL DEFAULT 'Active',
  batch_id CHAR(36) NOT NULL,
  issued_by VARCHAR(120) NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  revoked_by VARCHAR(120) NULL,
  revoke_reason VARCHAR(255) NULL,
  KEY idx_student_card_active (admission_no, session_name, status),
  KEY idx_student_card_batch (batch_id),
  CONSTRAINT fk_student_card_student FOREIGN KEY (admission_no) REFERENCES students(admission_no),
  CONSTRAINT fk_student_card_batch FOREIGN KEY (batch_id) REFERENCES student_card_print_batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
