// Run with: node --env-file=.env.local scripts/apply-notification-to-parents.js
const mysql = require("mysql2/promise");
const fs = require("node:fs/promises");
const path = require("node:path");
async function main() {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME, multipleStatements: true });
  try { await db.query(await fs.readFile(path.join(__dirname, "../database/notification-to-parents-schema.sql"), "utf8")); console.log("Notification to parents tables ready."); }
  finally { await db.end(); }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
