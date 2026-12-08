-- Staff designs reuse the validated card image assets used by the editor.
CREATE TABLE IF NOT EXISTS staff_card_designs (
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
  KEY idx_staff_card_designs_campus (campus, updated_at),
  CONSTRAINT fk_staff_card_design_front FOREIGN KEY (front_asset_id) REFERENCES student_card_design_assets(id),
  CONSTRAINT fk_staff_card_design_back FOREIGN KEY (back_asset_id) REFERENCES student_card_design_assets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
