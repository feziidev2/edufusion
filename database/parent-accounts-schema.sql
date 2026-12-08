-- ============================================================
-- Manage Accounts / Parent Portal (PRD module 05).
--
-- Run: node scripts/apply-parent-accounts.js
-- Safe to re-run (every statement is CREATE ... IF NOT EXISTS / INSERT IGNORE;
-- the ALTERs are guarded by the apply script).
--
-- PRD rules this schema encodes:
--   "Multiple guardians ko apne logins aur allowed children milen; shared
--    family password na ho."  -> one parent_accounts row per guardian with
--    its OWN password_hash, and per-child rights in parent_child_permissions.
--   "Unlink karne se student delete na ho." -> links and permissions are
--    child-side rows only; nothing here cascades into `students`.
--   "Edit contact, unlink child, suspend ya resend invite logged actions hon."
--    -> parent_account_log.
-- ============================================================
USE schoollms;

-- Login lifecycle. `Pending` = invite sent, not yet verified. `Suspended` is
-- separate from `Inactive` so a blocked login is distinguishable from an
-- account that simply was never finished.
ALTER TABLE parent_accounts
  MODIFY status ENUM('Pending', 'Verified', 'Active', 'Inactive', 'Suspended')
    NOT NULL DEFAULT 'Pending';

-- Identity + invite state on the account itself.
ALTER TABLE parent_accounts
  ADD COLUMN identity_verified TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN verified_by VARCHAR(100) NULL,
  ADD COLUMN verified_at DATETIME NULL,
  ADD COLUMN invited_at DATETIME NULL,
  ADD COLUMN last_invite_token VARCHAR(64) NULL;

-- Per-child rights. A guardian sees only the children linked to them AND only
-- the modules ticked here, so "authorized children" is enforced in SQL rather
-- than filtered in the UI.
CREATE TABLE IF NOT EXISTS parent_child_permissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  can_view_fees TINYINT(1) NOT NULL DEFAULT 1,
  can_view_results TINYINT(1) NOT NULL DEFAULT 0,
  can_view_attendance TINYINT(1) NOT NULL DEFAULT 1,
  can_view_documents TINYINT(1) NOT NULL DEFAULT 0,
  -- Free-text note, e.g. "separated parent — fees only".
  note VARCHAR(255) NULL,
  granted_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_parent_child (parent_id, admission_no),
  INDEX idx_perm_admission (admission_no),
  CONSTRAINT fk_perm_parent FOREIGN KEY (parent_id) REFERENCES parent_accounts (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Audit trail. Every contact edit, unlink, suspend, invite resend and
-- permission change lands here.
CREATE TABLE IF NOT EXISTS parent_account_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  -- Admission number when the action concerns one child (link/unlink).
  admission_no VARCHAR(32) NULL,
  detail TEXT NULL,
  actor VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_pal_parent (parent_id, id),
  INDEX idx_pal_created (created_at),
  CONSTRAINT fk_pal_parent FOREIGN KEY (parent_id) REFERENCES parent_accounts (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
