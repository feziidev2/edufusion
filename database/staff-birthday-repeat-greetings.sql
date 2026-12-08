-- Allow a staff member's birthday card/greeting to be sent or printed again.
-- Every attempt remains a separate audit-log entry. This migration is idempotent.
SET @has_staff_year_index := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'staff_birthday_greetings'
    AND index_name = 'idx_staff_birthday_staff_year'
);
SET @add_index_sql := IF(
  @has_staff_year_index = 0,
  'ALTER TABLE staff_birthday_greetings ADD INDEX idx_staff_birthday_staff_year (staff_id, greeting_year)',
  'SELECT 1'
);
PREPARE add_index_stmt FROM @add_index_sql;
EXECUTE add_index_stmt;
DEALLOCATE PREPARE add_index_stmt;

-- The replacement index must exist first because the foreign key also uses staff_id.
SET @has_unique := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'staff_birthday_greetings'
    AND index_name = 'uq_staff_birthday_greeting'
);
SET @drop_unique_sql := IF(
  @has_unique > 0,
  'ALTER TABLE staff_birthday_greetings DROP INDEX uq_staff_birthday_greeting',
  'SELECT 1'
);
PREPARE drop_unique_stmt FROM @drop_unique_sql;
EXECUTE drop_unique_stmt;
DEALLOCATE PREPARE drop_unique_stmt;
