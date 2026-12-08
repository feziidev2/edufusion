-- Student Promotion (PRD module 04): audit of every promotion decision.
-- The permanent student id never changes — only the enrollment moves to the
-- destination session/class, so this table is the readable history of from -> to.
CREATE TABLE IF NOT EXISTS student_promotions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no VARCHAR(32) NOT NULL,
  from_session VARCHAR(32) NOT NULL,
  to_session VARCHAR(32) NOT NULL,
  from_class VARCHAR(60) NOT NULL,
  to_class VARCHAR(60) NOT NULL,
  from_section VARCHAR(32) NOT NULL,
  to_section VARCHAR(32) NOT NULL,
  mode ENUM('Next Class', 'Same Class', 'Alumni') NOT NULL DEFAULT 'Next Class',
  promoted_by VARCHAR(100) NULL,
  promoted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_student_promotions_admission_no (admission_no),
  INDEX idx_student_promotions_to_session (to_session),
  CONSTRAINT fk_student_promotions_student
    FOREIGN KEY (admission_no) REFERENCES students(admission_no)
    ON DELETE CASCADE
);
