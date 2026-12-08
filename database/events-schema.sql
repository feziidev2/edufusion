-- ============================================================
-- Academic / Holiday Calendar events (PRD module 16)
--
-- Run: node scripts/apply-events.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- WHAT THIS MODULE IS CAREFUL ABOUT
--
-- "Holiday publish se scheduled attendance days update hon; already
--  finalized attendance ko silently overwrite na karein."
--
-- That is the whole design. A holiday is a change to the SCHEDULE, and
-- the schedule is the denominator of every attendance percentage. When a
-- holiday is published:
--
--   - the scheduled units inside the event's dates and audience are
--     marked as NOT a working day, so they leave the denominator;
--   - a unit that ALREADY carries a finalized attendance record is left
--     exactly as it is. It is counted, not overwritten, because a teacher
--     already marked that day and a holiday arriving later does not
--     un-mark it.
--
-- Every unit that was looked at is written to
-- academic_event_attendance_impact, so the decision is visible after the
-- fact instead of being a silent change.
--
-- The other rule the PRD sets: a draft is created, previewed, approved and
-- only then published - and the audience is notified as the last step,
-- with the message previewed before it is queued.
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------------
-- The event itself.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  event_type ENUM('Holiday', 'Exam', 'Meeting', 'Activity') NOT NULL DEFAULT 'Holiday',

  -- Required by the PRD. An event has a start and an end; a single day
  -- event is simply a range where both ends are the same day.
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  all_day TINYINT(1) NOT NULL DEFAULT 1,
  start_time TIME NULL,
  end_time TIME NULL,

  campus VARCHAR(100) NOT NULL,
  audience ENUM('All', 'Students', 'Staff', 'Parents', 'Class', 'Section') NOT NULL DEFAULT 'All',
  audience_value VARCHAR(120) NULL COMMENT 'Class or section name when the audience is one of those',

  -- 'Staff Only' events are for the staff: a staff briefing, an exam
  -- committee, a duty roster. They never reach the parent view and they
  -- are left out of every parent-facing export.
  visibility ENUM('Public', 'Staff Only') NOT NULL DEFAULT 'Public',

  -- 1 when the class scope was decided on the screen, even if the result is
  -- an empty list. It is what separates "the scope was set to nothing" from
  -- "the scope was never set, so the audience decides".
  class_scope_set TINYINT(1) NOT NULL DEFAULT 0,

  -- A working-day override means this day STILL counts as a working day,
  -- even though the event sits on a weekend or on another holiday.
  working_day_override TINYINT(1) NOT NULL DEFAULT 0,
  location VARCHAR(160) NULL,
  description VARCHAR(500) NULL,

  status ENUM('Draft', 'Approved', 'Published', 'Cancelled') NOT NULL DEFAULT 'Draft',

  notify_audience TINYINT(1) NOT NULL DEFAULT 0,
  notification_title VARCHAR(160) NULL,
  notification_body VARCHAR(500) NULL,

  approved_at DATETIME NULL,
  approved_by VARCHAR(120) NULL,
  published_at DATETIME NULL,
  published_by VARCHAR(120) NULL,
  cancelled_at DATETIME NULL,
  cancelled_by VARCHAR(120) NULL,
  cancel_reason VARCHAR(255) NULL,

  created_by VARCHAR(120) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Removable sample data',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_academic_events_dates (starts_on, ends_on),
  KEY idx_academic_events_status (status),
  KEY idx_academic_events_campus (campus, audience)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The classes an event actually touches.
--
-- The audience says WHO (all, students, staff, parents, a class, a
-- section). This table says WHICH CLASSES, and it is filled by dragging
-- a class into the affected column on the screen. An event with no row
-- here falls back to the audience, so nothing is ever silently scoped
-- narrower than the form says.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_event_classes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  section_name VARCHAR(32) NULL COMMENT 'A single section, or NULL for the whole class',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_academic_event_classes_event (event_id),
  KEY idx_academic_event_classes_class (class_name),
  CONSTRAINT fk_academic_event_classes_event
    FOREIGN KEY (event_id) REFERENCES academic_events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Overlaps with other events, and the acknowledgement of them.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_event_overlaps (
  event_id INT UNSIGNED NOT NULL,
  other_event_id INT UNSIGNED NOT NULL,
  kind VARCHAR(40) NOT NULL COMMENT 'Same dates, same scope, or both',
  acknowledged TINYINT(1) NOT NULL DEFAULT 0,
  acknowledged_by VARCHAR(120) NULL,
  acknowledged_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (event_id, other_event_id),
  KEY idx_academic_event_overlaps_other (other_event_id),
  CONSTRAINT fk_academic_event_overlaps_event
    FOREIGN KEY (event_id) REFERENCES academic_events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- What the publish did to the attendance schedule. Every unit that was
-- looked at is written here: changed, kept as a working day, or kept
-- because it was already finalized.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_event_attendance_impact (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  unit_id BIGINT UNSIGNED NOT NULL,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  department_name VARCHAR(120) NULL,
  unit_date DATE NOT NULL,
  action ENUM('Marked Holiday', 'Kept Working Day', 'Kept Finalized') NOT NULL,
  note VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_academic_event_impact_event (event_id),
  KEY idx_academic_event_impact_unit (unit_id),
  CONSTRAINT fk_academic_event_impact_event
    FOREIGN KEY (event_id) REFERENCES academic_events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- The notifications that were previewed and queued.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_event_notifications (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  channel ENUM('App', 'SMS', 'Email') NOT NULL DEFAULT 'App',
  audience VARCHAR(40) NOT NULL,
  recipients INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(160) NULL,
  body VARCHAR(500) NULL,
  status ENUM('Preview', 'Queued', 'Sent') NOT NULL DEFAULT 'Preview',
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_academic_event_notifications_event (event_id),
  CONSTRAINT fk_academic_event_notifications_event
    FOREIGN KEY (event_id) REFERENCES academic_events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Audit trail.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_event_logs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  detail VARCHAR(255) NULL,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_academic_event_logs_event (event_id),
  CONSTRAINT fk_academic_event_logs_event
    FOREIGN KEY (event_id) REFERENCES academic_events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
