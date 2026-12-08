-- ============================================================
-- Student Birthdays (PRD module 04, Student Birthdays).
--
-- Run: node scripts/apply-student-birthdays.js
-- Safe to re-run (idempotent CREATE ... IF NOT EXISTS / INSERT IGNORE).
--
-- The PRD requires: duplicate greetings must be prevented, and automated
-- messages must be opt-in and follow school settings. Neither is possible
-- without a durable log — this table is that log. UNIQUE (admission_no,
-- greeting_year) is what actually stops a second greeting going out in the
-- same year, at the database level rather than only in the UI.
-- ============================================================
USE schoollms;

-- NOTE: sms_templates.scope is an ENUM that only allows 'Inquiry' / 'General'.
-- It must be widened to include 'Birthday' before the INSERT IGNORE below can
-- succeed. That ALTER is not idempotent (MySQL has no ADD VALUE IF NOT EXISTS),
-- so scripts/apply-student-birthdays.js applies it only when the value is
-- missing and then re-runs this file's statements.

CREATE TABLE IF NOT EXISTS student_birthday_greetings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  -- Which birthday this greeting was for, so "one per student per year" holds
  -- even when the same student appears in next year's list.
  greeting_year SMALLINT UNSIGNED NOT NULL,
  -- How it went out: 'sms' | 'whatsapp' | 'card' (card = printed only).
  channel ENUM('SMS', 'WhatsApp', 'Card') NOT NULL DEFAULT 'SMS',
  status ENUM('Queued', 'Sent', 'Failed', 'Printed', 'Skipped') NOT NULL DEFAULT 'Queued',
  -- Why it was skipped: opt-out, no consent, no guardian mobile, duplicate.
  skip_reason VARCHAR(255) NULL,
  recipient VARCHAR(30) NULL,
  body TEXT NULL,
  -- 'manual' = officer pressed send; 'auto' = sent by the daily automation
  -- after the school opted in. Auto sends must never be possible otherwise.
  trigger_source ENUM('Manual', 'Auto') NOT NULL DEFAULT 'Manual',
  error VARCHAR(255) NULL,
  sent_by VARCHAR(100) NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  -- The duplicate guard. Same student, same birthday year -> only one row.
  UNIQUE KEY uq_birthday_greeting (admission_no, greeting_year),
  INDEX idx_birthday_year (greeting_year),
  INDEX idx_birthday_status (status),
  CONSTRAINT fk_birthday_student FOREIGN KEY (admission_no) REFERENCES students (admission_no)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Greeting templates. Applied with ON DUPLICATE KEY UPDATE by the apply script
-- so a row left behind by an earlier run gets its scope repaired.
INSERT IGNORE INTO sms_templates (code, name, body, scope) VALUES
  ('birthday-wish', 'Birthday Wish',
   'Dear {student_name}, wishing you a very happy birthday from everyone at {school}! - {campus}', 'Birthday'),
  ('birthday-parent', 'Birthday Notice To Parent',
   'Dear {guardian_name}, {student_name} turns {age} today ({date}). Wishing your child a happy birthday! - {school}', 'Birthday');

-- School settings for the opt-in rules. Default OFF: automated messages must
-- be switched on deliberately, never assumed.
INSERT IGNORE INTO school_settings (setting_key, setting_value) VALUES
  ('birthday_auto_greeting', '0'),
  ('birthday_greeting_template', 'birthday-wish'),
  ('birthday_greeting_lead_days', '0'),
  ('birthday_show_guardian_contact', '1'),
  ('birthday_show_age', '1');
