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
    const sql = fs.readFileSync(path.join(__dirname, "../database/student-attendance-manual-fallback-schema.sql"), "utf8");
    for (const statement of sql.split(/;\s*$/m).map((part) => part.trim()).filter(Boolean)) await connection.query(statement);
    const columns = [
      ["check_in", "TIME NULL"],
      ["check_out", "TIME NULL"],
      ["break_minutes", "SMALLINT UNSIGNED NOT NULL DEFAULT 0"],
      ["previous_status", "VARCHAR(32) NULL"],
      ["check_in_at", "DATETIME NULL"],
      ["check_out_at", "DATETIME NULL"],
      ["break_time", "TIME NULL"],
      ["previous_break_time", "TIME NULL"],
      ["previous_check_in_at", "DATETIME NULL"],
      ["previous_check_out_at", "DATETIME NULL"],
      ["previous_break_minutes", "SMALLINT UNSIGNED NULL"],
    ];
    for (const [name, definition] of columns) {
      const [rows] = await connection.query(`SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='student_attendance_manual_entries' AND COLUMN_NAME=?`, [name]);
      if (!rows.length) await connection.query(`ALTER TABLE student_attendance_manual_entries ADD COLUMN ${name} ${definition}`);
    }
    console.log("Student manual fallback schema applied.");
  } finally { await connection.end(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
