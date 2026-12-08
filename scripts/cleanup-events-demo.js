/**
 * Removes the Add / Manage Events sample data.
 *
 * Usage: node scripts/cleanup-events-demo.js
 *
 * Only events flagged is_demo = 1 are touched, and their overlaps, impact
 * rows, notifications and log lines go with them. An event that is not a
 * sample is never touched.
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
    "DELETE i FROM academic_event_attendance_impact i JOIN academic_events e ON e.id = i.event_id WHERE e.is_demo = 1",
    "DELETE n FROM academic_event_notifications n JOIN academic_events e ON e.id = n.event_id WHERE e.is_demo = 1",
    "DELETE l FROM academic_event_logs l JOIN academic_events e ON e.id = l.event_id WHERE e.is_demo = 1",
    "DELETE o FROM academic_event_overlaps o JOIN academic_events e ON e.id = o.event_id WHERE e.is_demo = 1",
    "DELETE FROM academic_events WHERE is_demo = 1",
  ];

  for (const step of steps) {
    const [result] = await conn.query(step);
    console.log(`${step} -> ${result.affectedRows} row(s)`);
  }

  await conn.end();
  console.log("calendar sample data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
