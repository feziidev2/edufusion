// Run with: node --env-file=.env.local scripts/apply-task-staff-assignees.js
const mysql = require("mysql2/promise");

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
  });
  try {
    const [before] = await connection.query(
      "SELECT (SELECT COUNT(*) FROM users WHERE role='staff') AS staffUsers, (SELECT COUNT(*) FROM staff WHERE status IN ('Active','Probation','On Leave')) AS currentStaff, (SELECT COUNT(*) FROM tasks) AS tasks",
    );
    const [columns] = await connection.query(
      "SELECT COLUMN_NAME,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tasks' AND COLUMN_NAME IN ('assignee_user_id','assignee_staff_id')",
    );
    if (!columns.some((column) => column.COLUMN_NAME === "assignee_staff_id")) {
      await connection.query("ALTER TABLE tasks ADD COLUMN assignee_staff_id INT UNSIGNED NULL AFTER assignee_user_id");
    }
    if (columns.find((column) => column.COLUMN_NAME === "assignee_user_id")?.IS_NULLABLE === "NO") {
      await connection.query("ALTER TABLE tasks MODIFY assignee_user_id INT UNSIGNED NULL");
    }
    const [indexes] = await connection.query(
      "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tasks' AND INDEX_NAME='idx_tasks_staff_assignee_status'",
    );
    if (!indexes.length) {
      await connection.query("ALTER TABLE tasks ADD KEY idx_tasks_staff_assignee_status (assignee_staff_id,status)");
    }
    const [foreignKeys] = await connection.query(
      "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tasks' AND CONSTRAINT_NAME='fk_tasks_staff_assignee'",
    );
    if (!foreignKeys.length) {
      await connection.query("ALTER TABLE tasks ADD CONSTRAINT fk_tasks_staff_assignee FOREIGN KEY (assignee_staff_id) REFERENCES staff(id)");
    }
    const [after] = await connection.query(
      "SELECT (SELECT COUNT(*) FROM users WHERE role='staff') AS staffUsers, (SELECT COUNT(*) FROM staff WHERE status IN ('Active','Probation','On Leave')) AS currentStaff, (SELECT COUNT(*) FROM tasks) AS tasks",
    );
    console.log(JSON.stringify({ before: before[0], after: after[0], migrated: true }));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
