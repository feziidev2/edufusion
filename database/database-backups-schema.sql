-- System Setup > Database Backups (PRD module 52).
-- Backup run registry: every run (scheduled, on-demand or uploaded) with its
-- artefact path, checksum, size, format and restore discipline.
-- Safe to re-run.

USE schoollms;

CREATE TABLE IF NOT EXISTS db_backups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backup_no VARCHAR(24) NOT NULL,
  scope VARCHAR(40) NOT NULL DEFAULT 'full',
  destination VARCHAR(80) NOT NULL DEFAULT 'local',
  backup_format ENUM('sql','xlsx') NOT NULL DEFAULT 'sql',
  file_path VARCHAR(255) NOT NULL DEFAULT '',
  file_size_bytes BIGINT UNSIGNED NULL,
  checksum VARCHAR(80) NOT NULL DEFAULT '',
  status ENUM('Queued','Running','Success','Failed','Restored','Tested') NOT NULL DEFAULT 'Queued',
  requested_by VARCHAR(120) NOT NULL DEFAULT '',
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  restore_point TINYINT(1) NOT NULL DEFAULT 0,
  restore_tested TINYINT(1) NOT NULL DEFAULT 0,
  notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_backup_no (backup_no),
  KEY idx_backup_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Installs that already have the table: add the format column when missing.
SET @has_backup_format := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'db_backups' AND COLUMN_NAME = 'backup_format'
);
SET @add_backup_format := IF(
  @has_backup_format > 0,
  'SELECT 1',
  'ALTER TABLE db_backups ADD COLUMN backup_format ENUM(''sql'',''xlsx'') NOT NULL DEFAULT ''sql'' AFTER destination'
);
PREPARE stmt_backup_format FROM @add_backup_format;
EXECUTE stmt_backup_format;
DEALLOCATE PREPARE stmt_backup_format;

-- The run notes carry the verifier detail (checksum, dump reason, restore
-- result). A fixed 255 character column truncated them mid-sentence and made
-- the whole run fail, so the column is widened to TEXT.
SET @notes_type := (
  SELECT DATA_TYPE FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'db_backups' AND COLUMN_NAME = 'notes'
);
SET @widen_notes := IF(
  @notes_type = 'text',
  'SELECT 1',
  'ALTER TABLE db_backups MODIFY COLUMN notes TEXT NULL'
);
PREPARE stmt_widen_notes FROM @widen_notes;
EXECUTE stmt_widen_notes;
DEALLOCATE PREPARE stmt_widen_notes;
