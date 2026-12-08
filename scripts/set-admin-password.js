/**
 * Resets the admin@edufusion.edu password to password123.
 * Loads .env.local itself (the Next.js dev server does this for the app,
 * but plain `node scripts/...` runs do not), then updates the users row
 * with a freshly generated bcrypt hash.
 *
 * Prints no secrets: only emails, roles, and boolean match results.
 * Usage: node scripts/set-admin-password.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const { hashSync, compareSync } = require("bcryptjs");

const NEW_PASSWORD = "password123";
const ADMIN_EMAIL = "admin@edufusion.edu";

function loadEnvLocal() {
  const file = path.join(__dirname, "..", ".env.local");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue; // real env wins
    const value = raw.replace(/^["']|["']$/g, "");
    process.env[key] = value;
  }
}

async function main() {
  loadEnvLocal();

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
  });

  try {
    const [before] = await connection.query(
      "SELECT id, name, email, role, password_hash FROM users WHERE email = ? LIMIT 1",
      [ADMIN_EMAIL],
    );

    if (!before.length) {
      const hash = hashSync(NEW_PASSWORD, 10);
      await connection.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')",
        ["Admin User", ADMIN_EMAIL, hash],
      );
      console.log(`No ${ADMIN_EMAIL} row existed — created one with role=admin.`);
    } else {
      const row = before[0];
      console.log(`Found user id=${row.id} name="${row.name}" role=${row.role}`);
      console.log(`Current hash matches '${NEW_PASSWORD}':`, compareSync(NEW_PASSWORD, row.password_hash));
      await connection.query("UPDATE users SET password_hash = ? WHERE id = ?", [
        hashSync(NEW_PASSWORD, 10),
        row.id,
      ]);
      console.log("Password hash updated.");
    }

    // Verify the write actually took effect.
    const [after] = await connection.query(
      "SELECT password_hash FROM users WHERE email = ? LIMIT 1",
      [ADMIN_EMAIL],
    );
    console.log("After update, matches 'password123':", compareSync(NEW_PASSWORD, after[0].password_hash));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Update failed:", error.message);
  process.exit(1);
});
