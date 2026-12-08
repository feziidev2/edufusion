-- ============================================================
-- Cards & Wallet — campus spending wallet.
-- Run: node scripts/apply-cards-wallet.js
-- Safe to re-run (every statement is CREATE TABLE IF NOT EXISTS).
--
-- Design notes:
--  * The wallet ledger is separate from the fee ledger: wallet value
--    never pays fees except through an explicit transfer, and nothing
--    here reads or writes fee tables.
--  * Top-ups land as Pending and credit the balance only after
--    verification. POS debits are atomic, blocked on negative balances
--    and enforce the card's daily limit.
--  * Refunds always credit the original transaction (reference_id) —
--    they never create free-standing money.
--  * Replacing a lost card issues a new card ref and retires the old
--    one in place; the balance and full history move with the link,
--    nothing is deleted.
-- ============================================================
USE schoollms;

CREATE TABLE IF NOT EXISTS wallet_cards (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  card_ref VARCHAR(24) NOT NULL COMMENT 'EDU-8842 — shown at POS instead of the row id',
  holder_type ENUM('Student', 'Parent') NOT NULL DEFAULT 'Student',
  holder_id BIGINT UNSIGNED NULL,
  holder_name VARCHAR(160) NOT NULL,
  guardian_name VARCHAR(160) NOT NULL DEFAULT '',
  campus VARCHAR(100) NOT NULL DEFAULT '',
  status ENUM('Active', 'Frozen', 'Lost', 'Retired') NOT NULL DEFAULT 'Active',
  daily_limit DECIMAL(12, 2) NOT NULL DEFAULT 3000.00,
  balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pin_required TINYINT(1) NOT NULL DEFAULT 1,
  replaced_from INT UNSIGNED NULL COMMENT 'Card this one replaces (history link)',
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_wallet_card_ref (card_ref),
  KEY idx_wallet_cards_holder (holder_type, holder_id),
  KEY idx_wallet_cards_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  card_id INT UNSIGNED NOT NULL,
  tx_type ENUM('Top-up', 'POS', 'Refund', 'Transfer') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL COMMENT 'Signed: credits positive, debits negative',
  method VARCHAR(60) NOT NULL DEFAULT '',
  status ENUM('Pending', 'Verified', 'Posted', 'Rejected', 'Refunded') NOT NULL DEFAULT 'Posted',
  receipt_no VARCHAR(24) NOT NULL COMMENT 'WLT-00918 — printed on the receipt',
  reference_id INT UNSIGNED NULL COMMENT 'Refund -> original transaction',
  note VARCHAR(255) NOT NULL DEFAULT '',
  created_by VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_wallet_receipt (receipt_no),
  KEY idx_wallet_tx_card (card_id),
  CONSTRAINT fk_wallet_tx_card
    FOREIGN KEY (card_id) REFERENCES wallet_cards (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
