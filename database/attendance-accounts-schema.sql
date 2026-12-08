-- ============================================================
-- Attendance Accounts (PRD module 13) — attendance operators
-- and device / integration accounts.
-- Run: node scripts/apply-attendance-accounts.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- Design notes:
--
--  * One table holds operator logins, hardware devices and
--    server-to-server integrations. They differ in who holds the
--    secret and how often it rotates, not in what they may do —
--    so the permission set is deliberately the same three
--    attendance capabilities and nothing else.
--
--  * THE POINT OF THIS TABLE IS WHAT IT CANNOT DO. An attendance
--    account has no fee flag, no results flag and no student-record
--    flag, so there is nothing to misconfigure later: fee invoices
--    and exam marks are unreachable from a credential minted here.
--
--  * The credential is stored as a SHA-256 hash with a short hint.
--    The secret is returned exactly once, at creation or rotation,
--    and cannot be read back. Revocation is a status change with a
--    recorded reason, never a delete, so the audit trail survives.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS attendance_accounts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(24) NOT NULL,
  name VARCHAR(120) NOT NULL,
  account_type ENUM('Operator', 'Device', 'Integration') NOT NULL DEFAULT 'Operator',
  contact VARCHAR(120) NULL COMMENT 'Operator phone/email, or the owner of a device',
  notes VARCHAR(255) NULL,

  -- Credential. Hash only; `credential_hint` is what the list shows.
  credential_hash VARCHAR(128) NOT NULL,
  credential_hint VARCHAR(12) NOT NULL,
  credential_issued_at DATETIME NULL,

  -- The only three capabilities an attendance account can ever hold.
  can_mark TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Manual marking on a roster',
  can_import TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Import punches from a file or device',
  can_correct TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Correct attendance after it was marked',

  status ENUM('Draft', 'Active', 'Suspended', 'Revoked') NOT NULL DEFAULT 'Draft',
  expires_at DATETIME NULL,
  activated_at DATETIME NULL,
  last_used_at DATETIME NULL,
  last_used_from VARCHAR(120) NULL,
  use_count INT UNSIGNED NOT NULL DEFAULT 0,

  revoked_at DATETIME NULL,
  revoke_reason VARCHAR(255) NULL,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_attendance_accounts_code (code),
  KEY idx_attendance_accounts_status (status),
  KEY idx_attendance_accounts_type (account_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What the account is allowed to touch. Empty scope means "nothing yet",
-- never "everything" — an unscoped account cannot mark anybody.
CREATE TABLE IF NOT EXISTS attendance_account_scopes (
  account_id INT UNSIGNED NOT NULL,
  scope_kind ENUM('campus', 'class', 'department') NOT NULL,
  scope_value VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (account_id, scope_kind, scope_value),
  KEY idx_attendance_scopes_value (scope_kind, scope_value),
  CONSTRAINT fk_attendance_scope_account
    FOREIGN KEY (account_id) REFERENCES attendance_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every lifecycle step: created, activated, scope changed, rotated,
-- suspended, revoked. Actor and reason are kept so a revoked secret can
-- always be explained afterwards.
CREATE TABLE IF NOT EXISTS attendance_account_log (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id INT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  detail VARCHAR(255) NULL,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attendance_log_account (account_id),
  CONSTRAINT fk_attendance_log_account
    FOREIGN KEY (account_id) REFERENCES attendance_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;