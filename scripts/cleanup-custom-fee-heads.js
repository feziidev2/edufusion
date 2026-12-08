/**
 * Removes the sample one-time fee heads.
 *
 * Usage: node scripts/cleanup-custom-fee-heads.js
 *
 * Only the heads flagged is_demo = 1 are removed, and only when no charge
 * has been raised against them - a head with charges on it is real.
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

  const [rows] = await conn.query(
    `SELECT f.id, f.name, (SELECT COUNT(*) FROM fee_charges c WHERE c.fee_head = f.name) AS charges
       FROM fee_types f WHERE f.is_demo = 1`,
  );

  for (const row of rows as { id: number; name: string; charges: number }[]) {
    if (Number(row.charges) > 0) {
      console.log(`kept: ${row.name} (${row.charges} charge(s) exist against it)`);
      continue;
    }
    await conn.query("DELETE FROM fee_types WHERE id = ?", [row.id]);
    console.log(`removed: ${row.name}`);
  }

  await conn.end();
  console.log("custom fee sample heads removed.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
