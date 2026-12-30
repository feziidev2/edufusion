-- ============================================================
-- Manage Campuses (PRD module 38) — campus registry.
-- Run: mysql -u root -p < database/campuses-schema.sql
-- Safe to re-run (idempotent CREATE IF NOT EXISTS / seed insert).
--
-- Design note: existing tables keep campus as a free-text
-- VARCHAR(100) holding the campus *name*. This registry is the
-- authoritative source of those names, so no mass migration is
-- required. Run scripts/backfill-campuses.js afterwards to pull
-- every distinct campus value already present in the database.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS campuses (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(20) NOT NULL,
  name VARCHAR(100) NOT NULL,
  address VARCHAR(255) NULL,
  timezone VARCHAR(60) NOT NULL DEFAULT 'Asia/Karachi',
  contact_phone VARCHAR(30) NULL,
  contact_email VARCHAR(150) NULL,
  principal VARCHAR(120) NULL,
  principal_email VARCHAR(150) NULL,
  principal_user_id INT UNSIGNED NULL,
  status ENUM('Active', 'Archived') NOT NULL DEFAULT 'Active',
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_campuses_code (code),
  UNIQUE KEY uq_campuses_name (name),
  KEY idx_campuses_status (status),
  KEY idx_campuses_principal_user (principal_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Default campus. Matches the VARCHAR default used across the
-- schema so existing rows reconcile with the registry.
INSERT IGNORE INTO campuses (code, name, timezone, sort_order) VALUES
  ('MAIN', 'Main Campus', 'Asia/Karachi', 1);

-- PRD module 38 "allowed users": which users may see/act on this campus.
-- Enforcement of this scope lands with the roles module (PRD 39); the
-- assignment itself is captured here so the field is real from day one.
CREATE TABLE IF NOT EXISTS campus_users (
  campus_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (campus_id, user_id),
  CONSTRAINT fk_cu_campus FOREIGN KEY (campus_id) REFERENCES campuses (id) ON DELETE CASCADE,
  CONSTRAINT fk_cu_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
