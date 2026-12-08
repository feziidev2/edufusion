-- ============================================================
-- Attendance Reports (PRD module 13 / reporting half)
--
-- Run: node scripts/apply-attendance-reports.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- WHY THESE TABLES EXIST AS SEPARATE THINGS
--
-- The instruction behind this screen says it in one line:
-- "Raw punches aur finalized attendance alag views hon."
--
-- So the data is stored apart as well, not just displayed apart:
--
--   attendance_units    -> the SCHEDULE. Which person was supposed to be
--                          where, on which date, for which unit (a period for
--                          a student, a shift for staff). This is the
--                          denominator. Nothing here is ever "attendance".
--
--   attendance_records  -> FINALIZED attendance. One row per unit, with the
--                          status a human (or a rule) settled on. This is
--                          what a percentage is calculated from.
--
--   attendance_punches  -> RAW punches. What a device actually reported,
--                          including duplicates, out-of-order events and
--                          unmatched people. A punch is evidence, not
--                          attendance: it is never counted on its own.
--
--   attendance_leaves   -> approved leave, which changes the denominator
--                          according to policy instead of guessing.
--
--   attendance_conflicts-> two sources disagreeing about the same unit,
--                          with the resolution kept for audit.
--
--   attendance_policies -> the rules. Leave treatment, half-day treatment
--                          and what an unmarked unit means live HERE, so
--                          the report can state them instead of hiding them.
--
-- POLICY IS DATA, NOT CODE
--
-- A percentage is only meaningful if you can say how it was produced. The
-- policy table holds:
--
--   leave_treatment      what an approved leave does to the denominator
--                         (exclude it, count it as attended, count it as absent)
--   half_day_treatment   what a half day is worth (1, 0.5, absent, excluded)
--   unmarked_treatment    what an unmarked unit means. The default is
--                         "exclude from the denominator", because an unmarked
--                         unit is not an absence and must not silently
--                         become one.
--
-- Every report prints the policy in force. If the number changes, the
-- reason is on the page.
-- ============================================================
USE schoollms;

-- ------------------------------------------------------------------
-- Policies: the rules a report is calculated with.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_policies (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  person_type ENUM('Student', 'Staff') NOT NULL DEFAULT 'Student',

  -- Which slice of the school this policy governs. The most specific
  -- matching policy wins; Global is the fallback.
  scope_kind ENUM('Global', 'Campus', 'Class', 'Department') NOT NULL DEFAULT 'Global',
  scope_value VARCHAR(120) NULL,

  -- Thresholds
  late_grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 10 COMMENT 'Arriving after start + grace is Late',
  full_day_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 480 COMMENT 'Staff: a full day in minutes',
  half_day_threshold_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 240 COMMENT 'Staff: below this many worked minutes is a half day',
  break_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 30 COMMENT 'Staff: unpaid break deducted from worked time',

  -- Treatment statements. These are printed on the report.
  leave_treatment ENUM('ExcludeFromDenominator', 'CountAsAttended', 'CountAsAbsent')
    NOT NULL DEFAULT 'ExcludeFromDenominator',
  half_day_treatment ENUM('CountAsAttended', 'CountAsHalf', 'CountAsAbsent', 'ExcludeFromDenominator')
    NOT NULL DEFAULT 'CountAsHalf',
  unmarked_treatment ENUM('ExcludeFromDenominator', 'CountAsAbsent')
    NOT NULL DEFAULT 'ExcludeFromDenominator',
  field_duty_treatment ENUM('CountAsAttended', 'CountAsHalf', 'ExcludeFromDenominator')
    NOT NULL DEFAULT 'CountAsAttended',

  effective_from DATE NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_attendance_policies_scope (person_type, scope_kind, scope_value),
  KEY idx_attendance_policies_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Scheduled units. The denominator lives here.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_units (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL COMMENT 'students.id or staff.id',
  person_name VARCHAR(160) NOT NULL,
  person_code VARCHAR(40) NULL COMMENT 'admission_no or employee_id',
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  department_name VARCHAR(120) NULL,

  unit_date DATE NOT NULL,
  unit_no SMALLINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Period number for students',
  unit_label VARCHAR(40) NOT NULL DEFAULT 'Period 1',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  planned_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 40,

  is_working_day TINYINT(1) NOT NULL DEFAULT 1 COMMENT 'A holiday is a scheduled unit that is not eligible',
  policy_id INT UNSIGNED NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Removable sample data',

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attendance_units_date (unit_date),
  KEY idx_attendance_units_person (person_type, person_id, unit_date),
  KEY idx_attendance_units_scope (campus, class_name, department_name),
  KEY idx_attendance_units_unit_date (unit_date, unit_no),
  CONSTRAINT fk_attendance_units_policy
    FOREIGN KEY (policy_id) REFERENCES attendance_policies (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Finalized attendance. One row per scheduled unit.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  unit_id BIGINT UNSIGNED NOT NULL,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  person_code VARCHAR(40) NULL,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  department_name VARCHAR(120) NULL,

  unit_date DATE NOT NULL,
  unit_no SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  unit_label VARCHAR(40) NOT NULL DEFAULT 'Period 1',

  status ENUM('Present', 'Absent', 'Late', 'Approved Leave', 'Half Day', 'Field Duty', 'Unmarked')
    NOT NULL DEFAULT 'Unmarked',
  source ENUM('Manual', 'Barcode', 'Biometric', 'Facial', 'Import', 'Correction')
    NOT NULL DEFAULT 'Manual',
  source_detail VARCHAR(120) NULL COMMENT 'Device code or operator behind the status',

  late_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  worked_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  remark VARCHAR(255) NULL,

  is_finalized TINYINT(1) NOT NULL DEFAULT 1,
  finalized_at DATETIME NULL,
  finalized_by VARCHAR(120) NULL,
  marked_by VARCHAR(120) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_attendance_records_unit (unit_id),
  KEY idx_attendance_records_date (unit_date),
  KEY idx_attendance_records_person (person_type, person_id, unit_date),
  KEY idx_attendance_records_status (status),
  KEY idx_attendance_records_source (source),
  CONSTRAINT fk_attendance_records_unit
    FOREIGN KEY (unit_id) REFERENCES attendance_units (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Raw punches. Evidence, not attendance.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_punches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  person_code VARCHAR(40) NULL,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(32) NULL,
  department_name VARCHAR(120) NULL,

  punch_at DATETIME NOT NULL,
  punch_date DATE NOT NULL,
  direction ENUM('In', 'Out') NOT NULL,
  source ENUM('Manual', 'Barcode', 'Biometric', 'Facial', 'Import') NOT NULL,
  device_code VARCHAR(60) NULL,
  account_code VARCHAR(24) NULL,
  quality ENUM('Accepted', 'Duplicate', 'Out Of Order', 'Unmatched', 'Rejected') NOT NULL DEFAULT 'Accepted',
  matched_unit_id BIGINT UNSIGNED NULL,
  raw_payload VARCHAR(255) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attendance_punches_date (punch_date),
  KEY idx_attendance_punches_person (person_type, person_id, punch_date),
  KEY idx_attendance_punches_unit (matched_unit_id),
  KEY idx_attendance_punches_source (source),
  KEY idx_attendance_punches_quality (quality),
  CONSTRAINT fk_attendance_punches_unit
    FOREIGN KEY (matched_unit_id) REFERENCES attendance_units (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Approved leave. Changes the denominator by policy, never by guesswork.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_leaves (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('Student', 'Staff') NOT NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  campus VARCHAR(100) NULL,
  leave_type VARCHAR(60) NOT NULL DEFAULT 'Medical',
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  total_days SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('Approved', 'Pending', 'Rejected') NOT NULL DEFAULT 'Approved',
  reference VARCHAR(40) NULL,
  approved_by VARCHAR(120) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attendance_leaves_person (person_type, person_id, from_date, to_date),
  KEY idx_attendance_leaves_date (from_date, to_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Source conflicts: two sources disagreeing about the same unit.
-- The detected set is derived from punches vs finalized records; this
-- table keeps the RESOLUTION, so a settled conflict is still explained
-- months later.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_conflicts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  unit_id BIGINT UNSIGNED NOT NULL,
  record_id BIGINT UNSIGNED NULL,
  person_id BIGINT UNSIGNED NOT NULL,
  person_name VARCHAR(160) NOT NULL,
  campus VARCHAR(100) NULL,
  class_name VARCHAR(60) NULL,
  unit_date DATE NOT NULL,
  unit_label VARCHAR(40) NULL,

  final_source VARCHAR(20) NOT NULL,
  final_status VARCHAR(20) NOT NULL,
  conflict_source VARCHAR(20) NOT NULL,
  conflict_status VARCHAR(20) NOT NULL,
  detail VARCHAR(255) NULL,

  resolution ENUM('Open', 'Resolved') NOT NULL DEFAULT 'Open',
  resolved_by VARCHAR(120) NULL,
  resolved_at DATETIME NULL,
  resolution_note VARCHAR(255) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_attendance_conflicts_unit_source (unit_id, conflict_source),
  KEY idx_attendance_conflicts_date (unit_date),
  KEY idx_attendance_conflicts_resolution (resolution),
  CONSTRAINT fk_attendance_conflicts_unit
    FOREIGN KEY (unit_id) REFERENCES attendance_units (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------
-- Report run log. Who pulled which report, over which window.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_report_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  report VARCHAR(40) NOT NULL,
  from_date DATE NULL,
  to_date DATE NULL,
  filters VARCHAR(255) NULL,
  row_count INT UNSIGNED NOT NULL DEFAULT 0,
  actor VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attendance_report_log_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
