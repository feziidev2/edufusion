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
    const [staff] = await connection.query(
      `SELECT s.id,CONCAT_WS(' ',s.first_name,s.last_name) AS name
       FROM staff s WHERE s.status IN ('Active','Probation','On Leave') ORDER BY s.id`,
    );
    if (!staff.length) throw new Error("No current staff to verify");
    await connection.beginTransaction();
    try {
      const taskNo = `TSK-VERIFY-${Date.now()}`;
      const [insert] = await connection.query(
        `INSERT INTO tasks (task_no,title,assignee_staff_id,campus,due_at,created_by_user_id,created_by_name)
         VALUES (?,'Verification',?,'Main Campus',DATE_ADD(NOW(), INTERVAL 1 DAY),1,'Verification')`,
        [taskNo, staff[0].id],
      );
      const [tasks] = await connection.query(
        `SELECT t.assignee_staff_id AS staffId,CONCAT_WS(' ',s.first_name,s.last_name) AS assignee
         FROM tasks t JOIN staff s ON s.id=t.assignee_staff_id WHERE t.id=?`,
        [insert.insertId],
      );
      if (Number(tasks[0]?.staffId) !== Number(staff[0].id)) {
        throw new Error("Staff assignee did not round trip");
      }
      console.log(JSON.stringify({ staffOptions: staff.length, storedTask: tasks[0] }));
    } finally {
      await connection.rollback();
    }
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
