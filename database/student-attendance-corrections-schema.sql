CREATE TABLE IF NOT EXISTS student_attendance_corrections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  record_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  from_status VARCHAR(32) NOT NULL,
  to_status VARCHAR(32) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  requested_by VARCHAR(120) NOT NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  state ENUM('Pending','Approved') NOT NULL DEFAULT 'Pending',
  approved_by VARCHAR(120) NULL,
  approved_at DATETIME NULL,
  KEY idx_attendance_correction_record (record_id),
  CONSTRAINT fk_attendance_correction_record FOREIGN KEY (record_id) REFERENCES attendance_records(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
