-- ============================================================
-- Exam Management > Exam Timetable — migration
-- Run: mysql -u root -p < database/exam-timetable-schema.sql
-- Or:  node scripts/apply-exam-timetable.js
--
-- exam_timetable_slots holds one exam sitting (exam/class/subject, date,
-- start/end, room, invigilator). Status flow is Draft -> Publish -> notify.
-- Room capacity and student counts are re-checked on every save/publish;
-- special accommodations live in restricted notes (admin only).
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS exam_timetable_slots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NOT NULL DEFAULT '',
  session_name VARCHAR(60) NOT NULL DEFAULT '',
  exam_id BIGINT UNSIGNED NULL,
  exam_no VARCHAR(24) NOT NULL DEFAULT '',
  exam_label VARCHAR(150) NOT NULL DEFAULT '',
  class_id BIGINT UNSIGNED NULL,
  class_name VARCHAR(60) NOT NULL DEFAULT '',
  section_ids VARCHAR(255) NOT NULL DEFAULT '',
  section_names VARCHAR(255) NOT NULL DEFAULT '',
  subject_id BIGINT UNSIGNED NULL,
  subject_name VARCHAR(120) NOT NULL DEFAULT '',
  exam_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room VARCHAR(60) NOT NULL DEFAULT '',
  room_capacity SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  invigilator_id BIGINT UNSIGNED NULL,
  invigilator_name VARCHAR(120) NOT NULL DEFAULT '',
  student_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  accommodations_restricted TINYINT(1) NOT NULL DEFAULT 0,
  restricted_notes TEXT NULL,
  notify_parents TINYINT(1) NOT NULL DEFAULT 1,
  notify_staff TINYINT(1) NOT NULL DEFAULT 1,
  status ENUM('Draft','Published') NOT NULL DEFAULT 'Draft',
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  admit_cards_issued_at DATETIME NULL,
  admit_cards_revision INT UNSIGNED NOT NULL DEFAULT 0,
  published_at DATETIME NULL,
  published_by VARCHAR(120) NOT NULL DEFAULT '',
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_by_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_ets_date (exam_date),
  KEY idx_ets_room (room, exam_date),
  KEY idx_ets_invigilator (invigilator_id, exam_date),
  KEY idx_ets_status (status),
  KEY idx_ets_class (class_name, exam_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS exam_timetable_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slot_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  detail VARCHAR(255) NOT NULL DEFAULT '',
  actor VARCHAR(120) NOT NULL DEFAULT '',
  happened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_etl_slot (slot_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS exam_timetable_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slot_id BIGINT UNSIGNED NOT NULL,
  channel ENUM('SMS','WhatsApp','App') NOT NULL DEFAULT 'App',
  audience ENUM('Parents','Staff','Students') NOT NULL DEFAULT 'Parents',
  recipients SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  message VARCHAR(255) NOT NULL DEFAULT '',
  status ENUM('Queued','Sent','Failed') NOT NULL DEFAULT 'Queued',
  detail VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_etn_slot (slot_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
