-- Student portal accounts.
--
-- A student has no school login. The portal gives them their own door into
-- the school: they sign in with their admission number and a PIN that the
-- school sets, and the portal then shows the courses they are enrolled in,
-- the lessons of those courses and the live sessions they may join.
--
-- The PIN is hashed the same way a staff password is, and the row carries the
-- student it belongs to so a pass can never be moved to another student.

CREATE TABLE IF NOT EXISTS student_portal_accounts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_id BIGINT UNSIGNED NOT NULL,
  admission_no VARCHAR(32) NOT NULL,
  pin_hash VARCHAR(255) NOT NULL DEFAULT '',
  pin_hint VARCHAR(16) NOT NULL DEFAULT '',
  status ENUM('Active','Locked','Disabled') NOT NULL DEFAULT 'Active',
  failed_login_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  last_login_at DATETIME NULL,
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_student_portal_student (student_id),
  UNIQUE KEY uq_student_portal_admission (admission_no),
  CONSTRAINT fk_student_portal_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The portal sign-in is public, so every attempt is written down: which
-- admission number was tried, from where and whether it worked.
CREATE TABLE IF NOT EXISTS student_portal_logins (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_id BIGINT UNSIGNED NULL,
  admission_no VARCHAR(32) NOT NULL DEFAULT '',
  outcome ENUM('Success','Wrong PIN','No Account','Locked','Inactive Student','Setup','Setup Failed') NOT NULL DEFAULT 'Wrong PIN',
  ip_address VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_student_portal_login_admission (admission_no),
  KEY idx_student_portal_login_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A student who has never used the portal sets their own PIN once, and does
-- it with the date of birth the register already holds. The outcome list
-- grew when that path was added.
ALTER TABLE student_portal_logins
  MODIFY COLUMN outcome ENUM('Success','Wrong PIN','No Account','Locked','Inactive Student','Setup','Setup Failed')
  NOT NULL DEFAULT 'Wrong PIN';
