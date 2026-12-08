--
-- Transport (PRD module 40) - the minimum the fee generator needs:
-- routes, their stops, and the riders assigned to them.
--
-- A rider's pricing lives on the ROUTE (monthly fee) and on the class
-- transport plan in fee_plans. An assignment can end; the next one starts
-- on its own effective date, which is how a route change prices from its
-- effective date.
--
-- Demo rows carry is_demo = 1 and are removed by
-- scripts/cleanup-transport-demo.js.
--

CREATE TABLE IF NOT EXISTS transport_routes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campus VARCHAR(100) NOT NULL,
  name VARCHAR(120) NOT NULL,
  code VARCHAR(30) NOT NULL,
  vehicle_no VARCHAR(40) NULL,
  monthly_fee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_route (campus, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transport_stops (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  route_id INT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  pickup_time VARCHAR(8) NULL,
  drop_time VARCHAR(8) NULL,
  fee DECIMAL(12,2) NULL COMMENT 'optional per-stop fee',
  sort_order INT NOT NULL DEFAULT 0,
  status ENUM('Active', 'Inactive') NOT NULL DEFAULT 'Active',
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_stop_route FOREIGN KEY (route_id) REFERENCES transport_routes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transport_assignments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(40) NOT NULL COMMENT 'Student admission number or stable standalone rider billing ID',
  student_name VARCHAR(120) NOT NULL COMMENT 'Rider name on transport bills',
  national_id VARCHAR(20) NULL COMMENT 'National ID for standalone riders; NULL for legacy student assignments',
  class_name VARCHAR(60) NULL,
  section_name VARCHAR(30) NULL,
  campus VARCHAR(100) NOT NULL,
  route_id INT UNSIGNED NOT NULL,
  stop_id INT UNSIGNED NULL,
  direction ENUM('Pickup & Drop', 'Pickup Only', 'Drop Only') NOT NULL DEFAULT 'Pickup & Drop',
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  status ENUM('Active', 'Ended', 'Cancelled') NOT NULL DEFAULT 'Active',
  notes VARCHAR(255) NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_assign_route FOREIGN KEY (route_id) REFERENCES transport_routes(id),
  INDEX idx_assign_student (admission_no),
  INDEX idx_assign_national_id (national_id),
  INDEX idx_assign_period (effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
