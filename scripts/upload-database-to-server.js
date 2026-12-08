/**
 * Uploads the combined schema bundle to a remote MySQL server.
 *
 * Usage (Node 18+):
 *   DB_HOST=1.2.3.4 DB_PORT=3306 DB_USER=root DB_PASS=secret DB_NAME=schoollms \
 *     node scripts/upload-database-to-server.js
 *
 * Behaviour:
 *   - creates the database if missing (utf8mb4 / utf8mb4_unicode_ci)
 *   - applies database/schoollms-full-schema.sql (all CREATE TABLE + seed INSERTs)
 *   - foreign key checks are disabled while loading, then re-enabled
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const cfg = {
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASS ?? process.env.DB_PASSWORD ?? "",
  database: process.env.DB_NAME || "schoollms",
};

const bundle = path.join(__dirname, "..", "database", "schoollms-full-schema.sql");

(async () => {
  if (!fs.existsSync(bundle)) {
    console.error(`Bundle not found: ${bundle}`);
    console.error("Run: node scripts/build-database-bundle.js");
    process.exit(1);
  }

  const sql = fs.readFileSync(bundle, "utf8");
  const conn = await mysql.createConnection({
    ...cfg,
    multipleStatements: true,
    connectTimeout: 20000,
  });

  console.log(`Connected to ${cfg.host}:${cfg.port} as ${cfg.user}`);

  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await conn.query(`USE \`${cfg.database}\``);
  console.log(`Database \`${cfg.database}\` ready`);

  // Split on statement boundaries is unnecessary: multipleStatements handles it.
  // The bundle wraps statements with FOREIGN_KEY_CHECKS=0 / =1 already.
  await conn.query(sql);
  console.log("Schema bundle applied");

  const [tables] = await conn.query(
    "SELECT TABLE_NAME AS t, TABLE_ROWS AS rows FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
    [cfg.database]
  );
  console.log(`Tables in \`${cfg.database}\`: ${tables.length}`);

  const empty = tables.filter((r) => !r.rows);
  if (empty.length) console.log(`Tables with no rows yet: ${empty.length}`);

  await conn.end();
  console.log("Upload complete.");
})().catch((err) => {
  console.error("Upload failed:", err.code || "", err.message);
  process.exit(1);
});
