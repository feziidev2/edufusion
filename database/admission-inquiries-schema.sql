-- ============================================================
-- Admission Inquiries (PRD module 03, part 1) + Send SMS To Inquiries (part 2).
-- Run: node scripts/apply-admission-inquiries.js
-- Safe to re-run (idempotent CREATE IF NOT EXISTS / INSERT IGNORE).
--
-- An inquiry is a pre-application lead: a parent who asked about admission
-- but has not started an application yet. It is deliberately a separate
-- table from admission_requests (which already holds submitted requests)
-- so the two funnels stay distinct.
--
-- PRD 03 rule this schema encodes: "Converted ka matlab student active
-- hona ho; sirf application create karne par converted na count karein."
-- Converting an inquiry only creates a draft application and moves the
-- inquiry to 'Application Started'. The move to 'Converted' happens later,
-- driven by the linked application actually reaching status 'Active'
-- (see syncConvertedInquiries in src/lib/admission-inquiries.ts).
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS admission_inquiries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  inquiry_no VARCHAR(32) NOT NULL,
  -- PRD required fields are marked NOT NULL below.
  contact_name VARCHAR(160) NOT NULL,
  mobile VARCHAR(30) NOT NULL,
  student_name VARCHAR(160) NULL,
  desired_class VARCHAR(60) NOT NULL,
  campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus',
  source VARCHAR(40) NOT NULL DEFAULT 'Walk-In',
  email VARCHAR(150) NULL,
  preferred_channel ENUM('Call', 'SMS', 'WhatsApp', 'Email') NOT NULL DEFAULT 'Call',
  assigned_officer VARCHAR(100) NULL,
  status ENUM(
    'New', 'Contacted', 'Visit Scheduled', 'Assessment',
    'Application Started', 'Converted', 'Not Interested', 'Closed'
  ) NOT NULL DEFAULT 'New',
  next_follow_up_at DATETIME NULL,
  notes TEXT NULL,
  -- Consent + opt-out both gate bulk SMS (PRD 03.2 filters, 03.3 skip rules).
  sms_consent TINYINT(1) NOT NULL DEFAULT 1,
  sms_opt_out TINYINT(1) NOT NULL DEFAULT 0,
  -- Link to the draft application created by "Convert to Application".
  application_id BIGINT UNSIGNED NULL,
  application_no VARCHAR(32) NULL,
  converted_at DATETIME NULL,
  closed_reason VARCHAR(255) NULL,
  created_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inq_no (inquiry_no),
  KEY idx_inq_status (status),
  KEY idx_inq_campus (campus),
  KEY idx_inq_officer (assigned_officer),
  KEY idx_inq_followup (next_follow_up_at),
  KEY idx_inq_mobile (mobile),
  KEY idx_inq_application (application_id),
  CONSTRAINT fk_inq_application FOREIGN KEY (application_id)
    REFERENCES admissions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every call / visit / meeting / stage move an officer records. PRD requires
-- actor + old value + new value + note, which is exactly these columns.
CREATE TABLE IF NOT EXISTS admission_inquiry_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  inquiry_id BIGINT UNSIGNED NOT NULL,
  event_type ENUM('Created', 'Call', 'Visit', 'Meeting', 'Stage Change', 'Note', 'Converted', 'Closed', 'SMS') NOT NULL,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NULL,
  outcome VARCHAR(255) NULL,
  note TEXT NULL,
  actor VARCHAR(100) NOT NULL,
  happened_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ev_inquiry (inquiry_id),
  KEY idx_ev_happened (happened_at),
  CONSTRAINT fk_ev_inquiry FOREIGN KEY (inquiry_id)
    REFERENCES admission_inquiries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Reusable message templates with {placeholders}. Seeded below; the dedicated
-- SMS Templates screen (PRD module 37) will own these once it is built.
CREATE TABLE IF NOT EXISTS sms_templates (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(60) NOT NULL,
  name VARCHAR(120) NOT NULL,
  body TEXT NOT NULL,
  scope ENUM('Inquiry', 'General') NOT NULL DEFAULT 'Inquiry',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sms_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO sms_templates (code, name, body, scope) VALUES
  ('inquiry-welcome', 'Inquiry Welcome',
   'Dear {contact_name}, thank you for your interest in {school} for {student_name} ({class}). Our admission office will contact you shortly. - {campus}', 'Inquiry'),
  ('inquiry-reminder', 'Follow-up Reminder',
   'Dear {contact_name}, this is a reminder about your admission inquiry for {class} at {school}. Please visit us or call the admission office for assistance. - {campus}', 'Inquiry'),
  ('inquiry-assessment', 'Assessment Invitation',
   'Dear {contact_name}, your inquiry {inquiry_no} has moved to assessment for {student_name} ({class}). Please confirm a suitable date with the admission office. - {campus}', 'Inquiry'),
  ('inquiry-general', 'General Announcement',
   'Dear {contact_name}, {school} has an important update for families interested in {class}. Please contact the admission office for details. - {campus}', 'Inquiry');

-- Cross-module opt-out register (PRD 03.3: "Opt-out recipients skip").
-- Kept separate from the inquiry so a STOP reply is honoured for every future
-- message to that number, not only the inquiry that recorded it.
CREATE TABLE IF NOT EXISTS sms_opt_outs (
  mobile VARCHAR(30) NOT NULL PRIMARY KEY,
  reason VARCHAR(255) NULL,
  source VARCHAR(60) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per send batch, so "Send Now" vs "Schedule" and per-batch totals are
-- auditable.
CREATE TABLE IF NOT EXISTS inquiry_sms_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(32) NOT NULL,
  template_code VARCHAR(60) NULL,
  template_name VARCHAR(120) NULL,
  body TEXT NOT NULL,
  filters JSON NULL,
  recipient_count INT NOT NULL DEFAULT 0,
  queued_count INT NOT NULL DEFAULT 0,
  sent_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  total_segments INT NOT NULL DEFAULT 0,
  scheduled_at DATETIME NULL,
  created_by VARCHAR(100) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batch_no (batch_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per recipient message. History is shown on the inquiry record, so
-- this must survive independently of the batch view.
CREATE TABLE IF NOT EXISTS inquiry_sms_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  inquiry_id BIGINT UNSIGNED NOT NULL,
  mobile VARCHAR(30) NOT NULL,
  body TEXT NOT NULL,
  segments INT NOT NULL DEFAULT 1,
  status ENUM('Queued', 'Sent', 'Delivered', 'Failed', 'Skipped') NOT NULL DEFAULT 'Queued',
  skip_reason VARCHAR(255) NULL,
  error VARCHAR(255) NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_msg_batch (batch_id),
  KEY idx_msg_inquiry (inquiry_id),
  KEY idx_msg_status (status),
  CONSTRAINT fk_msg_batch FOREIGN KEY (batch_id)
    REFERENCES inquiry_sms_batches (id) ON DELETE CASCADE,
  CONSTRAINT fk_msg_inquiry FOREIGN KEY (inquiry_id)
    REFERENCES admission_inquiries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
