-- Campus principal binding (idempotent via scripts/apply-campus-principal.js)
-- A campus principal is a users row with role 'admin' and campus_id set to the
-- campus they belong to. The main administrator keeps campus_id NULL.
ALTER TABLE campuses
  ADD COLUMN principal_email VARCHAR(150) NULL AFTER principal,
  ADD COLUMN principal_user_id INT UNSIGNED NULL AFTER principal_email,
  ADD KEY idx_campuses_principal_user (principal_user_id);

ALTER TABLE users
  ADD COLUMN campus_id INT UNSIGNED NULL AFTER staff_id,
  ADD KEY idx_users_campus_id (campus_id);
