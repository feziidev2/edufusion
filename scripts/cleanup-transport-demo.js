/**
 * Removes the sample transport data.
 *
 * Usage: node scripts/cleanup-transport-demo.js
 *
 * Only what was seeded with is_demo = 1 is removed. A route or a
 * rider that has been billed keeps its charges (those live on the fee
 * tables and are not deleted here).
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

  await conn.query(
    `DELETE a FROM transport_assignments a
       LEFT JOIN transport_routes r ON r.id = a.route_id WHERE a.is_demo = 1`,
  );
  await conn.query(
    `DELETE s FROM transport_stops s JOIN transport_routes r ON r.id = s.route_id WHERE r.is_demo = 1`,
  );
  const [removed] = await conn.query("DELETE FROM transport_routes WHERE is_demo = 1");
  console.log("routes removed:", removed.affectedRows);

  await conn.end();
  console.log("transport demo data removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
