CREATE TABLE IF NOT EXISTS staff_break_sessions (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 staff_id INT UNSIGNED NOT NULL,
 attendance_date DATE NOT NULL,
 started_at DATETIME NOT NULL,
 ended_at DATETIME NULL,
 started_by VARCHAR(120) NOT NULL,
 ended_by VARCHAR(120) NULL,
 active_staff INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN ended_at IS NULL THEN staff_id ELSE NULL END) STORED,
 UNIQUE KEY uq_staff_active_break(active_staff),
 KEY idx_staff_break_day(staff_id,attendance_date),
 CONSTRAINT fk_break_staff FOREIGN KEY(staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
