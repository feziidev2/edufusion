CREATE TABLE IF NOT EXISTS subject_catalog_mappings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  subject_id INT UNSIGNED NOT NULL UNIQUE,
  class_id INT UNSIGNED NULL,
  section_id INT UNSIGNED NULL,
  academic_year_id INT UNSIGNED NULL,
  teacher_staff_id INT UNSIGNED NULL,
  effective_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_scm_subject FOREIGN KEY (subject_id) REFERENCES subjects(id),
  CONSTRAINT fk_scm_class FOREIGN KEY (class_id) REFERENCES classes(id),
  CONSTRAINT fk_scm_section FOREIGN KEY (section_id) REFERENCES sections(id),
  CONSTRAINT fk_scm_year FOREIGN KEY (academic_year_id) REFERENCES academic_years(id),
  CONSTRAINT fk_scm_staff FOREIGN KEY (teacher_staff_id) REFERENCES staff(id)
);

CREATE TABLE IF NOT EXISTS subject_catalog_changes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  subject_id INT UNSIGNED NOT NULL,
  actor_user_id INT UNSIGNED NOT NULL,
  action VARCHAR(20) NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_scc_subject (subject_id, created_at),
  CONSTRAINT fk_scc_subject FOREIGN KEY (subject_id) REFERENCES subjects(id),
  CONSTRAINT fk_scc_actor FOREIGN KEY (actor_user_id) REFERENCES users(id)
);
