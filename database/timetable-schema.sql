-- ============================================================
-- Add Timetable (PRD module 15)
--
-- Run: node scripts/apply-timetable.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- THE SHAPE OF THIS FEATURE
--
-- "Add Timetable" is a four step job:
--
--   1. pick the scope      campus / session / class / section / shift
--   2. set the structure    which weekdays, which periods, which are breaks
--   3. fill the entries     subject, teacher, room, effective dates
--   4. check and publish    conflicts, then Save Draft, then Publish
--
-- So the data is stored in the same four shapes:
--
--   timetable_versions   the scope of one timetable, and its lifecycle.
--                        A version is Draft, Published or Archived. It is
--                        never deleted: a published timetable is history,
--                        and its START DATE is the thing a reader needs
--                        to know, so the date is stored on the version
--                        itself and printed on the published card.
--
--   timetable_periods    the grid: weekday x period, with start and end
--                        times, and whether a slot is teaching or a break.
--
--   timetable_entries    what actually happens in a slot: subject, teacher,
--                        room, and the dates the entry applies to. The
--                        entry carries its own effective dates because a
--                        teacher can change for a term without the whole
--                        timetable being rewritten.
--
--   timetable_logs       who created, published or archived what.
--
-- WHY EFFECTIVE DATES ARE ON THE ENTRY
--
-- A conflict is only a conflict if both timetables are live at the same
-- time. Two versions with different date ranges never clash, so the overlap
-- test needs the dates on the entry, not just on the version.
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------------
-- One timetable for one class / section / shift / session.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS timetable_versions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NOT NULL,
  session_name VARCHAR(32) NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  section_name VARCHAR(32) NOT NULL,
  shift VARCHAR(20) NOT NULL DEFAULT 'Morning',
  version_no INT UNSIGNED NOT NULL DEFAULT 1,

  status ENUM('Draft', 'Published', 'Archived') NOT NULL DEFAULT 'Draft',

  -- The dates this version is in force. effective_from is REQUIRED before
  -- publishing: a published timetable without a start date cannot be read
  -- by anyone who needs to know which one is live.
  effective_from DATE NULL,
  effective_to DATE NULL,

  notes VARCHAR(255) NULL,
  created_by VARCHAR(120) NULL,
  published_at DATETIME NULL,
  published_by VARCHAR(120) NULL,
  archived_at DATETIME NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_timetable_versions_scope (campus, session_name, class_name, section_name, shift),
  KEY idx_timetable_versions_status (status),
  KEY idx_timetable_versions_dates (effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The grid: which weekdays exist and what each period looks like.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS timetable_periods (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  version_id INT UNSIGNED NOT NULL,
  weekday TINYINT UNSIGNED NOT NULL COMMENT '1 = Monday ... 7 = Sunday',
  period_no SMALLINT UNSIGNED NOT NULL,
  period_label VARCHAR(40) NOT NULL DEFAULT 'Period 1',
  kind ENUM('Teaching', 'Break') NOT NULL DEFAULT 'Teaching',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE KEY uq_timetable_periods_slot (version_id, weekday, period_no),
  KEY idx_timetable_periods_version (version_id),
  CONSTRAINT fk_timetable_periods_version
    FOREIGN KEY (version_id) REFERENCES timetable_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- What happens in a slot.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS timetable_entries (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  version_id INT UNSIGNED NOT NULL,
  period_id INT UNSIGNED NULL,
  weekday TINYINT UNSIGNED NOT NULL,
  period_no SMALLINT UNSIGNED NOT NULL,

  subject_id INT UNSIGNED NULL,
  subject_name VARCHAR(120) NOT NULL,
  teacher_id INT UNSIGNED NULL,
  teacher_name VARCHAR(120) NOT NULL,
  room VARCHAR(60) NULL,

  -- When this entry applies. A NULL means "the whole version range".
  effective_from DATE NULL,
  effective_to DATE NULL,

  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_timetable_entries_version (version_id),
  KEY idx_timetable_entries_slot (weekday, period_no),
  KEY idx_timetable_entries_teacher (teacher_name),
  KEY idx_timetable_entries_room (room),
  CONSTRAINT fk_timetable_entries_version
    FOREIGN KEY (version_id) REFERENCES timetable_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_timetable_entries_period
    FOREIGN KEY (period_id) REFERENCES timetable_periods (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Audit trail.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS timetable_logs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  version_id INT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  detail VARCHAR(255) NULL,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_timetable_logs_version (version_id),
  CONSTRAINT fk_timetable_logs_version
    FOREIGN KEY (version_id) REFERENCES timetable_versions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
