// Run with: node --env-file=.env.local scripts/apply-student-card-designs.js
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
    const sql = await fs.readFile(path.join(__dirname, "../database/student-card-designs-schema.sql"), "utf8");
    await connection.query(sql);
    const [designColumns] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='student_card_designs' AND COLUMN_NAME='back_asset_id'",
    );
    if (!designColumns.length) {
      await connection.query("ALTER TABLE student_card_designs ADD COLUMN back_asset_id CHAR(36) NULL AFTER front_asset_id");
      await connection.query("ALTER TABLE student_card_designs ADD CONSTRAINT fk_student_card_design_back FOREIGN KEY (back_asset_id) REFERENCES student_card_design_assets(id)");
    }
    const [columns] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='student_card_print_batches' AND COLUMN_NAME IN ('design_id','design_snapshot')",
    );
    const existing = new Set(columns.map((column) => column.COLUMN_NAME));
    if (!existing.has("design_id")) await connection.query("ALTER TABLE student_card_print_batches ADD COLUMN design_id CHAR(36) NULL");
    if (!existing.has("design_snapshot")) await connection.query("ALTER TABLE student_card_print_batches ADD COLUMN design_snapshot JSON NULL");
    console.log("Student card design tables ready.");
  } finally {
    await connection.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
