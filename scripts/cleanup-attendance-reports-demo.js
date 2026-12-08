/**
 * Removes the Attendance Reports sample data.
 *
 * Usage: node scripts/cleanup-attendance-reports-demo.js
 *
 * Only rows flagged is_demo = 1 are touched. The policies the sample
 * created are kept, because they are the rules a real report needs - they
 * are not sample records, they are configuration.
 */
const mysql = require("mysql2/promise");

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  const steps = [
    "DELETE FROM attendance_punches WHERE is_demo = 1",
    "DELETE FROM attendance_conflicts WHERE is_demo = 1",
    "DELETE FROM attendance_leaves WHERE is_demo = 1",
    "DELETE FROM attendance_records WHERE is_demo = 1",
    "DELETE FROM attendance_units WHERE is_demo = 1",
  ];

  for (const step of steps) {
    const [result] = await conn.query(step);
    console.log(`${step} -> ${result.affectedRows} row(s)`);
  }

  await conn.end();
  console.log("attendance reports sample data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
