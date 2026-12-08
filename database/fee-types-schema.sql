-- ============================================================
-- Fee Types / Fee Heads — migration
-- Run: mysql -u root -p < database/fee-types-schema.sql
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS fee_types (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  description VARCHAR(255) NULL,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fee_types_name_campus (name, campus)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed common fee heads (safe re-runs)
INSERT INTO fee_types (name, campus, description) VALUES
  ('Tuition Fee', 'Main Campus', 'Monthly tuition fee head'),
  ('Admission Fee', 'Main Campus', 'One-time admission charge'),
  ('Transport Fee', 'Main Campus', 'Bus / van route fee'),
  ('Exam Fee', 'Main Campus', 'Examination and registration fee'),
  ('Library Fee', 'Main Campus', 'Library subscription fee')
ON DUPLICATE KEY UPDATE name = VALUES(name);
