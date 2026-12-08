-- Allow assignment to an HR staff record even when no login account exists.
-- Existing user assignments and notifications remain intact.
ALTER TABLE tasks MODIFY assignee_user_id INT UNSIGNED NULL;
ALTER TABLE tasks ADD COLUMN assignee_staff_id INT UNSIGNED NULL AFTER assignee_user_id;
ALTER TABLE tasks ADD KEY idx_tasks_staff_assignee_status (assignee_staff_id, status);
ALTER TABLE tasks ADD CONSTRAINT fk_tasks_staff_assignee FOREIGN KEY (assignee_staff_id) REFERENCES staff(id);
