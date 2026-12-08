/**
 * Removes the Add Timetable sample data.
 *
 * Usage: node scripts/cleanup-timetable-demo.js
 *
 * Only versions flagged is_demo = 1 are touched, and their periods,
 * entries and log lines go with them. A timetable that is not a sample is
 * never touched.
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
    "DELETE p FROM timetable_periods p JOIN timetable_versions v ON v.id = p.version_id WHERE v.is_demo = 1",
    "DELETE e FROM timetable_entries e JOIN timetable_versions v ON v.id = e.version_id WHERE v.is_demo = 1",
    "DELETE l FROM timetable_logs l JOIN timetable_versions v ON v.id = l.version_id WHERE v.is_demo = 1",
    "DELETE FROM timetable_versions WHERE is_demo = 1",
  ];

  for (const step of steps) {
    const [result] = await conn.query(step);
    console.log(`${step} -> ${result.affectedRows} row(s)`);
  }

  await conn.end();
  console.log("timetable sample data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
