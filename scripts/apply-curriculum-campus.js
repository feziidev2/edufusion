/**
 * Adds campus scoping to the syllabus (curriculum) tables.
 * Safe to re-run: checks information_schema before altering.
 * Usage: node scripts/apply-curriculum-campus.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

try {
  const env = fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8");
  for (const line of env.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trim().startsWith("#")) {
      const key = line.slice(0, index).trim();
      if (!(key in process.env)) process.env[key] = line.slice(index + 1).trim();
    }
  }
} catch { /* fall back to defaults */ }

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
  });
  try {
    const [cols] = await connection.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'curriculum' AND COLUMN_NAME = 'campus'",
    );
    if (!cols.length) {
      await connection.query("ALTER TABLE curriculum ADD COLUMN campus VARCHAR(100) NOT NULL DEFAULT 'Main Campus' AFTER subject_id");
      console.log("Added curriculum.campus");
    } else {
      console.log("curriculum.campus already exists");
    }
    const [idx] = await connection.query("SHOW INDEX FROM curriculum WHERE Key_name = 'uq_curriculum_session_class_subject'");
    const hasCampus = idx.some((row) => row.Column_name === "campus");
    if (!hasCampus) {
      await connection.query("ALTER TABLE curriculum DROP INDEX uq_curriculum_session_class_subject, ADD UNIQUE KEY uq_curriculum_session_class_subject_campus (academic_session_id, class_id, subject_id, campus)");
      console.log("Updated unique key to include campus");
    } else {
      console.log("Unique key already includes campus");
    }
    const [rows] = await connection.query("SELECT campus, COUNT(*) AS n FROM curriculum GROUP BY campus");
    console.log("Curriculum by campus:", rows.map((row) => row.campus + "=" + row.n).join(", "));
  } finally {
    await connection.end();
  }
}

main().catch((error) => { console.error("Migration failed:", error.message); process.exit(1); });
