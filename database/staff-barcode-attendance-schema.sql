CREATE TABLE IF NOT EXISTS staff_barcode_attendance_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL,
  card_id CHAR(36) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  device VARCHAR(100) NOT NULL,
  attendance_session VARCHAR(100) NOT NULL,
  event_type ENUM('Arrival','Departure') NOT NULL,
  scanned_at DATETIME(3) NOT NULL,
  scanned_by VARCHAR(120) NOT NULL,
  KEY idx_staff_barcode_day (staff_id, scanned_at),
  KEY idx_staff_barcode_campus (campus, scanned_at),
  CONSTRAINT fk_staff_barcode_staff FOREIGN KEY (staff_id) REFERENCES staff(id),
  CONSTRAINT fk_staff_barcode_card FOREIGN KEY (card_id) REFERENCES staff_card_credentials(card_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
