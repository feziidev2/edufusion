/**
 * Applies database/admission-requests-schema.sql to the configured MySQL database.
 * Safe to re-run: every statement is CREATE ... IF NOT EXISTS.
 * Usage: node scripts/apply-admission-requests.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

// Plain node does not read .env.local — load it so DB creds match the app.
try {
  const env = fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8");
  for (const line of env.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trim().startsWith("#")) {
      const key = line.slice(0, index).trim();
      if (!(key in process.env)) process.env[key] = line.slice(index + 1).trim();
    }
  }
} catch { /* fall back to defaults below */ }

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, "..", "database", "admission-requests-schema.sql"), "utf8");
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
    multipleStatements: true,
  });

  try {
    await connection.query(sql);
    const [tables] = await connection.query("SHOW TABLES LIKE 'admission_request%'");
    console.log("Tables created:", tables.map((row) => Object.values(row)[0]).join(", "));

    const [requests] = await connection.query("DESCRIBE admission_requests");
    console.log(`admission_requests columns: ${requests.length}`);

    const [events] = await connection.query("DESCRIBE admission_request_events");
    console.log(`admission_request_events columns: ${events.length}`);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Schema apply failed:", error.message);
  process.exit(1);
});
