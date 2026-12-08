/**
 * Applies database/student-birthdays-schema.sql to the configured database.
 * Safe to re-run: every statement is CREATE ... IF NOT EXISTS / INSERT IGNORE.
 * Usage: node scripts/apply-student-birthdays.js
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
  const sql = fs.readFileSync(path.join(__dirname, "..", "database", "student-birthdays-schema.sql"), "utf8");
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

    // ALTER ... ENUM above is not idempotent, so apply it here instead and keep
    // the .sql file free of statements that break on a re-run.
    const [columns] = await connection.query("SHOW COLUMNS FROM sms_templates LIKE 'scope'");
    const type = String(columns[0]?.Type ?? "");
    if (!type.includes("'Birthday'")) {
      await connection.query(
        "ALTER TABLE sms_templates MODIFY scope ENUM('Inquiry', 'Birthday', 'General') NOT NULL DEFAULT 'Inquiry'",
      );
      console.log("Extended sms_templates.scope with 'Birthday'");
    } else {
      console.log("sms_templates.scope already allows 'Birthday'");
    }
    // ON DUPLICATE KEY UPDATE (not INSERT IGNORE): the first run of this script
    // landed these rows with an empty scope because the enum did not yet allow
    // 'Birthday', and INSERT IGNORE would happily leave that broken row alone.
    await connection.query(
      `INSERT INTO sms_templates (code, name, body, scope) VALUES
         ('birthday-wish', 'Birthday Wish',
          'Dear {student_name}, wishing you a very happy birthday from everyone at {school}! - {campus}', 'Birthday'),
         ('birthday-parent', 'Birthday Notice To Parent',
          'Dear {guardian_name}, {student_name} turns {age} today ({date}). Wishing your child a happy birthday! - {school}', 'Birthday')
       ON DUPLICATE KEY UPDATE name = VALUES(name), body = VALUES(body), scope = VALUES(scope)`,
    );

    const [tables] = await connection.query("SHOW TABLES LIKE 'student_birthday_greetings'");
    console.log("Table ready:", tables.map((row) => Object.values(row)[0]).join(", ") || "(none)");
    const [templates] = await connection.query("SELECT code, name FROM sms_templates WHERE scope = 'Birthday'");
    console.log("Birthday templates:", templates.map((t) => t.code).join(", ") || "(none)");
    const [settings] = await connection.query(
      "SELECT setting_key, setting_value FROM school_settings WHERE setting_key LIKE 'birthday%' ORDER BY setting_key",
    );
    console.log("Birthday settings:", settings);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Schema apply failed:", error.message);
  process.exit(1);
});
