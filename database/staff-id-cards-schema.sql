-- Staff ID-card credentials and immutable print/reissue history.
-- Card credentials are deliberately separate from attendance device mappings.
CREATE TABLE IF NOT EXISTS staff_card_saved_setups (
  user_id INT NOT NULL PRIMARY KEY,
  school_name VARCHAR(100) NOT NULL,
  template_name VARCHAR(40) NOT NULL,
  print_layout VARCHAR(40) NOT NULL,
  valid_from DATE NOT NULL,
  valid_until DATE NOT NULL,
  design_id CHAR(36) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_card_print_batches (
  id CHAR(36) NOT NULL PRIMARY KEY,
  template_name VARCHAR(40) NOT NULL,
  print_layout VARCHAR(40) NOT NULL,
  output_type ENUM('PDF','Print') NOT NULL,
  card_count INT UNSIGNED NOT NULL,
  printed_by VARCHAR(120) NOT NULL,
  printed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_card_credentials (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  card_id CHAR(36) NOT NULL UNIQUE,
  barcode_code CHAR(18) NULL UNIQUE,
  staff_id INT UNSIGNED NOT NULL,
  valid_from DATE NOT NULL,
  valid_until DATE NOT NULL,
  status ENUM('Active','Revoked','Expired') NOT NULL DEFAULT 'Active',
  batch_id CHAR(36) NOT NULL,
  issued_by VARCHAR(120) NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  revoked_by VARCHAR(120) NULL,
  revoke_reason VARCHAR(255) NULL,
  KEY idx_staff_card_active (staff_id, status),
  KEY idx_staff_card_batch (batch_id),
  CONSTRAINT fk_staff_card_staff FOREIGN KEY (staff_id) REFERENCES staff(id),
  CONSTRAINT fk_staff_card_batch FOREIGN KEY (batch_id) REFERENCES staff_card_print_batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
