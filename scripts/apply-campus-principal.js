/**
 * Adds the campus-principal binding columns (idempotent).
 *
 *   campuses.principal_email      login email generated when a campus is created
 *   campuses.principal_user_id    users.id of that campus's principal account
 *   users.campus_id               home campus for a campus principal
 *                                 (NULL for the main administrator and staff)
 *
 * Run: node --env-file=.env.local scripts/apply-campus-principal.js
 */
const mysql = require("mysql2/promise");

async function ensureColumn(connection, table, column, definition) {
  const [rows] = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  if (rows.length) {
    console.log(`  ok  ${table}.${column} already exists`);
    return;
  }
  await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
  console.log(`  add ${table}.${column}`);
}

async function ensureIndex(connection, table, indexName, definition) {
  const [rows] = await connection.query(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName],
  );
  if (rows.length) {
    console.log(`  ok  ${table}.${indexName} already exists`);
    return;
  }
  await connection.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
  console.log(`  add ${table}.${indexName}`);
}

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });
  try {
    await ensureColumn(connection, "campuses", "principal_email", "principal_email VARCHAR(150) NULL AFTER principal");
    await ensureColumn(connection, "campuses", "principal_user_id", "principal_user_id INT UNSIGNED NULL AFTER principal_email");
    await ensureIndex(connection, "campuses", "idx_campuses_principal_user", "KEY idx_campuses_principal_user (principal_user_id)");
    await ensureColumn(connection, "users", "campus_id", "campus_id INT UNSIGNED NULL AFTER staff_id");
    await ensureIndex(connection, "users", "idx_users_campus_id", "KEY idx_users_campus_id (campus_id)");
    console.log("Campus principal schema ready.");
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
