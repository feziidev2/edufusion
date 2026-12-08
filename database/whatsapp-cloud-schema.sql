-- WhatsApp Cloud API (Meta) configuration.
--
-- The school runs one provider only: the WhatsApp Cloud API (Meta Graph API).
-- The access token and the webhook verify token are stored encrypted with a key
-- derived from AUTH_SECRET, so the settings screen keeps showing them masked
-- while the server can really talk to Meta.
--
-- Run once on an existing installation (MySQL 8 has no "ADD COLUMN IF NOT
-- EXISTS", so the migration is applied through a small runner that checks
-- information_schema first).

ALTER TABLE wa_api_settings_versions
  ADD COLUMN phone_number_id VARCHAR(40) NULL AFTER business_number,
  ADD COLUMN waba_id VARCHAR(40) NULL AFTER account_id,
  ADD COLUMN graph_api_version VARCHAR(12) NOT NULL DEFAULT 'v21.0' AFTER waba_id,
  ADD COLUMN api_token_enc TEXT NULL AFTER api_token_masked,
  ADD COLUMN webhook_token_enc TEXT NULL AFTER webhook_verify_token,
  ADD COLUMN template_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER templates_synced;

-- Delivery receipts coming back from Meta (sent / delivered / read / failed).
ALTER TABLE wa_parent_messages
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER status,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

ALTER TABLE wa_staff_messages
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER status,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

ALTER TABLE wa_marksheet_messages
  ADD COLUMN provider_ref VARCHAR(120) NULL AFTER status,
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER provider_ref,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

-- The admit-card, test-mark and combined-result workflows carry the same
-- provider reference and delivery receipt columns.
ALTER TABLE wa_admitcard_messages
  ADD COLUMN provider_ref VARCHAR(120) NULL AFTER status,
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER provider_ref,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

ALTER TABLE wa_mark_messages
  ADD COLUMN provider_ref VARCHAR(120) NULL AFTER status,
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER provider_ref,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

ALTER TABLE wa_combined_messages
  ADD COLUMN provider_ref VARCHAR(120) NULL AFTER status,
  ADD COLUMN delivery_status VARCHAR(24) NOT NULL DEFAULT '' AFTER provider_ref,
  ADD COLUMN delivery_at DATETIME NULL AFTER delivery_status;

-- Inbound messages (parent replies) for the RoboBuddy hand-over queue.
CREATE TABLE IF NOT EXISTS wa_inbound_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  provider VARCHAR(60) NOT NULL DEFAULT 'Meta Cloud API',
  wa_id VARCHAR(64) NOT NULL DEFAULT '',
  phone VARCHAR(32) NOT NULL DEFAULT '',
  body TEXT NULL,
  context VARCHAR(160) NOT NULL DEFAULT '',
  received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  handled TINYINT(1) NOT NULL DEFAULT 0,
  INDEX idx_wa_inbound_received (received_at),
  INDEX idx_wa_inbound_phone (phone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
