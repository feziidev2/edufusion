-- ============================================================
-- Website Management — public site content.
-- Run: node scripts/apply-website-management.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- Design notes:
--  * Public content is a separate registry from school records. Nothing
--    here links to students, rosters or fee data, so a public page can
--    never leak a private record by accident.
--  * Gallery items publish only when photo consent is confirmed and a
--    caption exists — the API enforces it, the UI shows the gate.
--  * Class cards reference a class by name + campus (the classes table
--    is the picker's source); no roster or application data is stored
--    on the card.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS website_settings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  public_name VARCHAR(160) NOT NULL DEFAULT '',
  contact_line VARCHAR(160) NOT NULL DEFAULT '',
  address VARCHAR(255) NOT NULL DEFAULT '',
  admission_link VARCHAR(255) NOT NULL DEFAULT '',
  banner_text TEXT NULL,
  updated_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS website_gallery_items (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  caption VARCHAR(255) NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  status ENUM('Draft', 'Review', 'Published') NOT NULL DEFAULT 'Draft',
  consent_confirmed TINYINT(1) NOT NULL DEFAULT 0,
  image_url VARCHAR(255) NOT NULL DEFAULT '',
  image_meta VARCHAR(120) NOT NULL DEFAULT '',
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_website_gallery_status (status),
  KEY idx_website_gallery_order (sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS website_class_cards (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  class_name VARCHAR(120) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  age_guidance VARCHAR(160) NOT NULL DEFAULT '',
  description TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status ENUM('Draft', 'Review', 'Published') NOT NULL DEFAULT 'Draft',
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_website_cards_status (status),
  KEY idx_website_cards_order (sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
