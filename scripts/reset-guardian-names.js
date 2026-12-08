/**
 * Restores students.father_name to NULL. The parent-accounts test run sets it
 * when linking, and the API clears it on delete — this is a safety net for any
 * interrupted run that left a stale guardian name behind.
 * Usage: node scripts/reset-guardian-names.js
 */
const mysql = require("mysql2/promise");

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
  });

  try {
    const [result] = await connection.query("UPDATE students SET father_name = NULL WHERE father_name IS NOT NULL");
    console.log(`Cleared father_name on ${result.affectedRows} student row(s).`);
    const [rows] = await connection.query("SELECT admission_no, full_name, father_name FROM students LIMIT 5");
    console.log(JSON.stringify(rows, null, 2));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Reset failed:", error.message);
  process.exit(1);
});