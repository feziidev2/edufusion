CREATE TABLE IF NOT EXISTS student_card_design_assets (
  id CHAR(36) NOT NULL PRIMARY KEY,
  filename VARCHAR(40) NOT NULL UNIQUE,
  mime_type ENUM('image/png','image/jpeg') NOT NULL,
  byte_size INT UNSIGNED NOT NULL,
  width INT UNSIGNED NOT NULL,
  height INT UNSIGNED NOT NULL,
  uploaded_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS student_card_designs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  layout_json JSON NOT NULL,
  front_asset_id CHAR(36) NULL,
  back_asset_id CHAR(36) NULL,
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_student_card_designs_campus (campus, updated_at),
  CONSTRAINT fk_student_card_design_front FOREIGN KEY (front_asset_id) REFERENCES student_card_design_assets(id),
  CONSTRAINT fk_student_card_design_back FOREIGN KEY (back_asset_id) REFERENCES student_card_design_assets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The migration script also adds nullable design_id and design_snapshot columns
-- to student_card_print_batches without changing existing print history.
