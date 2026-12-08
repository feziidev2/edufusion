-- ============================================================
-- Manage Biometric Devices (PRD) — the device registry.
-- Run: node scripts/apply-biometric-devices.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- Design notes:
--
--  * THE POINT OF THIS MODULE IS WHAT IT DOES NOT OWN. A device is a
--    source of punches, never a register: attendance stays in
--    attendance_units / attendance_records / attendance_punches, and
--    nothing here writes to them. Disabling or revoking a device is a
--    status change with a reason, so the attendance already collected
--    from it survives untouched.
--
--  * Activation is a gate, not a button. Draft -> Active is refused
--    until the device has passed its configuration checks, has at
--    least one person-ID mapping and has completed a sample sync, so
--    a device can never start producing punches nobody can attribute.
--
--  * Mappings live on the device row they belong to. Replacing a
--    device copies the active mappings forward and retires the old
--    unit in place — the old rows are never deleted, which is what
--    "preserve mapping history" means in practice.
--
--  * Sample events are marked is_sample = 1. They exercise the
--    matching pipeline and are excluded from attendance forever.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS biometric_devices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(24) NOT NULL COMMENT 'BD-0001 — shown everywhere instead of the row id',
  name VARCHAR(120) NOT NULL,
  serial VARCHAR(60) NOT NULL COMMENT 'identifier / serial — unique among live units',
  campus VARCHAR(100) NOT NULL,
  location VARCHAR(120) NOT NULL DEFAULT '',
  device_type VARCHAR(40) NOT NULL COMMENT 'Fingerprint / Face / Card / Face + fingerprint',
  timezone VARCHAR(60) NOT NULL DEFAULT 'Asia/Karachi',
  connection_method VARCHAR(40) NOT NULL DEFAULT 'Secure API',
  sync_interval_minutes INT UNSIGNED NOT NULL DEFAULT 5,
  restricted_credentials TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = reject punches whose device person ID is not mapped',

  status ENUM('Draft', 'Active', 'Disabled', 'Retired') NOT NULL DEFAULT 'Draft',

  -- Health, as reported by the last successful contact.
  firmware VARCHAR(40) NOT NULL DEFAULT '',
  vendor VARCHAR(60) NOT NULL DEFAULT '',
  clock_drift_seconds INT NOT NULL DEFAULT 0,
  last_test_at DATETIME NULL,
  last_test_ok TINYINT(1) NULL,
  last_test_note VARCHAR(255) NULL,
  last_sync_at DATETIME NULL,

  -- The device credential. Status only: revoking never touches attendance.
  credential_status ENUM('Active', 'Disabled', 'Revoked') NOT NULL DEFAULT 'Active',
  credential_hint VARCHAR(12) NOT NULL DEFAULT '',
  credential_revoked_at DATETIME NULL,
  credential_revoke_reason VARCHAR(255) NULL,

  -- Set on the replacement unit, pointing at the unit it took over from.
  replaced_from INT UNSIGNED NULL,

  disable_reason VARCHAR(255) NULL,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_biometric_devices_code (code),
  KEY idx_biometric_devices_status (status),
  KEY idx_biometric_devices_campus (campus)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Device person ID -> school person. One row per (device, device person id);
-- re-mapping reactivates the row rather than inserting a second one, so the
-- first assignment is never silently overwritten without a trace.
CREATE TABLE IF NOT EXISTS biometric_device_mappings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  device_person_id VARCHAR(40) NOT NULL,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_code VARCHAR(40) NOT NULL DEFAULT '',
  person_name VARCHAR(160) NOT NULL DEFAULT '',
  campus VARCHAR(100) NOT NULL DEFAULT '',
  removed_at DATETIME NULL,
  removed_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_biometric_map_person (device_id, device_person_id),
  KEY idx_biometric_map_target (person_type, person_id),
  CONSTRAINT fk_biometric_map_device
    FOREIGN KEY (device_id) REFERENCES biometric_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What the device reported. Pending -> Matched/Unmatched/Rejected is decided
-- by the mapping table at sync time; `restricted_credentials` turns an
-- unmapped ID into a rejection instead of an unmatched event.
CREATE TABLE IF NOT EXISTS biometric_device_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  device_person_id VARCHAR(40) NOT NULL DEFAULT '',
  person_type ENUM('Student', 'Staff') NULL,
  person_id BIGINT UNSIGNED NULL,
  person_name VARCHAR(160) NOT NULL DEFAULT '',
  punch_at DATETIME NOT NULL,
  direction ENUM('In', 'Out') NOT NULL DEFAULT 'In',
  status ENUM('Pending', 'Matched', 'Unmatched', 'Rejected') NOT NULL DEFAULT 'Pending',
  is_sample TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = test payload, never an attendance fact',
  note VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  KEY idx_biometric_events_device (device_id, status),
  KEY idx_biometric_events_punch (punch_at),
  CONSTRAINT fk_biometric_events_device
    FOREIGN KEY (device_id) REFERENCES biometric_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Lifecycle: created, tested, mapped, synced, activated, replaced,
-- disabled, credential revoked. Actor and reason are kept so a device
-- that stopped reporting can always be explained afterwards.
CREATE TABLE IF NOT EXISTS biometric_device_log (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  detail VARCHAR(255) NULL,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  KEY idx_biometric_log_device (device_id),
  CONSTRAINT fk_biometric_log_device
    FOREIGN KEY (device_id) REFERENCES biometric_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
