// Run with: node --env-file=.env.local scripts/apply-staff-card-designs.js
const mysql = require("mysql2/promise");
const fs = require("node:fs/promises");
const path = require("node:path");

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
    multipleStatements: true,
  });
  try {
    await connection.query(await fs.readFile(path.join(__dirname, "../database/staff-card-designs-schema.sql"), "utf8"));
    const [columns] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='staff_card_print_batches' AND COLUMN_NAME IN ('design_id','design_snapshot')",
    );
    const existing = new Set(columns.map((column) => column.COLUMN_NAME));
    if (!existing.has("design_id")) await connection.query("ALTER TABLE staff_card_print_batches ADD COLUMN design_id CHAR(36) NULL");
    if (!existing.has("design_snapshot")) await connection.query("ALTER TABLE staff_card_print_batches ADD COLUMN design_snapshot JSON NULL");
    const [setupColumns] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='staff_card_saved_setups' AND COLUMN_NAME='design_id'",
    );
    if (!setupColumns.length) await connection.query("ALTER TABLE staff_card_saved_setups ADD COLUMN design_id CHAR(36) NULL");
    console.log("Staff card design tables ready.");
  } finally {
    await connection.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
