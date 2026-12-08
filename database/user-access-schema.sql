-- Per-user module access (Add User → "who is giving access to what").
--
-- One row per module for every account whose access is restricted. A user
-- without any row keeps the full navigation (the legacy behaviour).

CREATE TABLE IF NOT EXISTS user_module_access (
  user_id INT UNSIGNED NOT NULL,
  module_key VARCHAR(80) NOT NULL,
  granted TINYINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, module_key),
  CONSTRAINT fk_uma_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
