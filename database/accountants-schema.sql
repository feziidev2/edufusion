CREATE TABLE IF NOT EXISTS finance_accountants (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  staff_id INT UNSIGNED NOT NULL UNIQUE,
  campus VARCHAR(100) NOT NULL,
  email VARCHAR(150) NULL,
  status ENUM('Active','Suspended') NOT NULL DEFAULT 'Active',
  permissions_json JSON NOT NULL,
  approval_limit DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_finance_accountants_campus (campus,status),
  CONSTRAINT fk_finance_accountant_staff FOREIGN KEY (staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_cash_accounts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  campus VARCHAR(100) NOT NULL,
  account_type ENUM('Cash','Bank','Gateway') NOT NULL,
  reference VARCHAR(100) NULL,
  status ENUM('Active','Archived') NOT NULL DEFAULT 'Active',
  created_by VARCHAR(120) NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_finance_cash_name_campus (name,campus)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_handovers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  accountant_id INT UNSIGNED NOT NULL,
  cash_account_id INT UNSIGNED NOT NULL,
  campus VARCHAR(100) NOT NULL,
  handover_date DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  status ENUM('Pending','Approved','Rejected') NOT NULL DEFAULT 'Pending',
  submitted_by VARCHAR(120) NOT NULL,
  reviewed_by VARCHAR(120) NULL,
  reviewed_at DATETIME NULL,
  review_note VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_finance_handover_campus (campus,status,handover_date),
  CONSTRAINT fk_finance_handover_accountant FOREIGN KEY (accountant_id) REFERENCES finance_accountants(id),
  CONSTRAINT fk_finance_handover_cash FOREIGN KEY (cash_account_id) REFERENCES finance_cash_accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_access_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(40) NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(40) NOT NULL,
  old_value JSON NULL,
  new_value JSON NULL,
  actor VARCHAR(120) NOT NULL,
  reason VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_finance_audit_entity (entity_type,entity_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
