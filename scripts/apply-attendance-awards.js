const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

(async () => {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });
  try {
    const sql = fs.readFileSync(path.join(__dirname, "../database/attendance-awards-schema.sql"), "utf8");
    for (const statement of sql.split(/;\s*$/m).map((part) => part.trim()).filter(Boolean)) await connection.query(statement);
    console.log("Attendance awards schema applied.");
  } finally {
    await connection.end();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
