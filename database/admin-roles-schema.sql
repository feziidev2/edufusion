-- Admin Roles Management (PRD module 50 / roles): role registry with permission
-- switches, campus scope and the users each role covers.

CREATE TABLE IF NOT EXISTS admin_roles (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(255) NOT NULL DEFAULT '',
  campus_scope VARCHAR(120) NOT NULL DEFAULT 'All Campuses',
  cross_campus_reporting TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_view TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_create TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_edit TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_approve TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_publish TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_export TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_reverse TINYINT UNSIGNED NOT NULL DEFAULT 0,
  perm_delete TINYINT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('Active', 'Archived') NOT NULL DEFAULT 'Active',
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_admin_roles_name (name),
  KEY idx_admin_roles_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The users a role covers.
CREATE TABLE IF NOT EXISTS admin_role_users (
  role_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, user_id),
  CONSTRAINT fk_aru_role FOREIGN KEY (role_id) REFERENCES admin_roles (id) ON DELETE CASCADE,
  CONSTRAINT fk_aru_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
