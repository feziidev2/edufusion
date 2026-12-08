-- Append-only manual attendance audit. The latest row is the current manual mark.
CREATE TABLE IF NOT EXISTS staff_manual_attendance_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  attendance_date DATE NOT NULL,
  status ENUM('Present','Absent','Late','Half Day','Approved Leave','Field Duty') NOT NULL,
  check_in TIME NULL,
  check_out TIME NULL,
  break_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  reason VARCHAR(500) NOT NULL,
  previous_status VARCHAR(32) NULL,
  previous_source VARCHAR(20) NULL,
  actor VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff_manual_latest (staff_id, attendance_date, id),
  CONSTRAINT fk_staff_manual_staff FOREIGN KEY (staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
