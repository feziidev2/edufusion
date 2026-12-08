const fs = require("fs");
const mysql = require("mysql2/promise");

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("=") && !line.trim().startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]),
);

(async () => {
  const conn = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD ?? "",
    database: env.DB_NAME,
    multipleStatements: true,
  });
  const sql = fs.readFileSync("database/subjects-schema.sql", "utf8");
  await conn.query(sql);
  const [tables] = await conn.query(`SHOW TABLES`);
  console.log("TABLES:", JSON.stringify(tables));
  const [subs] = await conn.query(`SELECT s.code, s.name, g.name AS groupName FROM subjects s LEFT JOIN subject_groups g ON g.id = s.group_id ORDER BY s.code`);
  console.log("SUBJECTS:", JSON.stringify(subs));
  const [teachers] = await conn.query(`SELECT id, name, role FROM users WHERE role = 'staff'`);
  console.log("TEACHERS:", JSON.stringify(teachers));
  await conn.end();
})().catch((error) => {
  console.error("FAILED:", error.message);
  process.exit(1);
});
