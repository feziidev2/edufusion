/**
 * Seeds the one-time fee heads the custom fee screen bills with.
 *
 * Usage: node scripts/seed-custom-fee-heads.js
 *
 * "Misal field trip ya replacement card" - those are the examples the PRD
 * gives, so the school needs heads for them. Both are flagged is_demo = 1
 * and are removed by:
 *
 *   node scripts/cleanup-custom-fee-heads.js
 */
const mysql = require("mysql2/promise");

const HEADS = [
  { name: "Field Trip", campus: "Main Campus", description: "One-time charge for a field trip" },
  { name: "Replacement Card", campus: "Main Campus", description: "Replacement of a lost identity or library card" },
];

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  await conn.query("DELETE FROM fee_types WHERE is_demo = 1");

  for (const head of HEADS) {
    await conn.query(
      `INSERT INTO fee_types (name, campus, description, status, is_demo) VALUES (?, ?, ?, 'Active', 1)`,
      [head.name, head.campus, head.description],
    );
  }

  const [rows] = await conn.query("SELECT name, campus FROM fee_types WHERE is_demo = 1 ORDER BY name");
  console.log("custom fee heads seeded:", rows);
  await conn.end();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
