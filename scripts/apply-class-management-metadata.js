// Run with: node --env-file=.env.local scripts/apply-class-management-metadata.js
const mysql = require("mysql2/promise");

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
  });
  try {
    const [columns] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='classes' AND COLUMN_NAME IN ('management_details','archived_at')",
    );
    const existing = new Set(columns.map((column) => column.COLUMN_NAME));
    if (!existing.has("management_details")) {
      await connection.query("ALTER TABLE classes ADD COLUMN management_details JSON NULL");
    }
    if (!existing.has("archived_at")) {
      await connection.query("ALTER TABLE classes ADD COLUMN archived_at DATETIME NULL");
    }
    console.log("Class management metadata columns ready.");
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
