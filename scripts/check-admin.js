/**
 * Verifies the admin seed credential and prints the current user row.
 * Usage: node scripts/check-admin.js
 */
const mysql = require("mysql2/promise");
const { compareSync } = require("bcryptjs");

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
  });

  try {
    const [users] = await connection.query("SELECT id, name, email, role, LEFT(password_hash, 7) AS hashPrefix FROM users");
    console.log("Users:", JSON.stringify(users, null, 2));

    const [admin] = await connection.query("SELECT password_hash FROM users WHERE email = ? LIMIT 1", ["admin@edufusion.edu"]);
    if (!admin.length) return console.log("No admin@edufusion.edu row exists.");
    console.log("Matches 'password123':", compareSync("password123", admin[0].password_hash));

    const [students] = await connection.query("SELECT admission_no, full_name, father_name FROM students LIMIT 5");
    console.log("Students:", JSON.stringify(students, null, 2));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Check failed:", error.message);
  process.exit(1);
});