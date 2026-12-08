USE schoollms;

CREATE TABLE IF NOT EXISTS staff_birthday_greetings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  greeting_year SMALLINT UNSIGNED NOT NULL,
  channel ENUM('SMS', 'WhatsApp', 'Card') NOT NULL DEFAULT 'Card',
  status ENUM('Sent', 'Failed', 'Printed', 'Skipped') NOT NULL,
  recipient VARCHAR(120) NULL,
  body TEXT NULL,
  error VARCHAR(255) NULL,
  sent_by VARCHAR(120) NOT NULL,
  sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff_birthday_staff_year (staff_id, greeting_year),
  KEY idx_staff_birthday_log (sent_at),
  CONSTRAINT fk_staff_birthday_staff FOREIGN KEY (staff_id) REFERENCES staff (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO school_settings (setting_key, setting_value) VALUES
  ('staff_birthday_window_days', '0'),
  ('staff_birthday_greeting_template', 'Happy Birthday {staff_name}! Wishing you a wonderful year ahead from everyone at {school}.');
