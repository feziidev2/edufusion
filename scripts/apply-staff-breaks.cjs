const fs = require("node:fs");
const mysql = require("mysql2/promise");
process.loadEnvFile(".env.local");
(async () => { const db = await mysql.createConnection({ host:process.env.DB_HOST, port:Number(process.env.DB_PORT || 3306), user:process.env.DB_USER, password:process.env.DB_PASSWORD || "", database:process.env.DB_NAME }); try { await db.query(fs.readFileSync("database/staff-break-sessions.sql", "utf8")); console.log("Staff break schema ready"); } finally { await db.end(); } })().catch((error) => { console.error(error.message); process.exitCode=1; });
