/**
 * Applies database/parent-accounts-schema.sql.
 *
 * The SQL file is written to be re-runnable, but the two ALTER statements are
 * not: MySQL has no "ADD COLUMN IF NOT EXISTS". This script applies each ALTER
 * separately and skips any column or enum value that already exists, so running
 * it twice is harmless.
 *
 * Usage: node scripts/apply-parent-accounts.js
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "database", "parent-accounts-schema.sql");

/** Existing columns on a table, lowercased. */
async function columnsOf(conn, table) {
  const [rows] = await conn.query(`SHOW COLUMNS FROM \`${table}\``);
  return new Set(rows.map((r) => r.Field.toLowerCase()));
}

/** Existing values of an ENUM column. */
async function enumValues(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  if (!rows.length) return new Set();
  const type = rows[0].COLUMN_TYPE; // enum('a','b','c')
  const inner = type.slice(type.indexOf("(") + 1, type.lastIndexOf(")"));
  return new Set(inner.split(",").map((v) => v.trim().replace(/^'|'$/g, "")));
}

/** Splits the schema file on `;` at end of line, ignoring comment-only chunks. */
function statements(sql) {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
}

(async () => {
  const sql = fs.readFileSync(SCHEMA, "utf8");
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  // 1. CREATE TABLE statements are already idempotent — run them as written.
  for (const statement of statements(sql).filter((s) => /^CREATE TABLE/i.test(s))) {
    await conn.query(statement);
    console.log("created:", statement.match(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i)[1]);
  }

  // 2. New columns, added one at a time so a re-run skips what exists.
  const wanted = [
    "identity_verified",
    "verified_by",
    "verified_at",
    "invited_at",
    "last_invite_token",
  ];
  const existing = await columnsOf(conn, "parent_accounts");
  const types = {
    identity_verified: "TINYINT(1) NOT NULL DEFAULT 0",
    verified_by: "VARCHAR(100) NULL",
    verified_at: "DATETIME NULL",
    invited_at: "DATETIME NULL",
    last_invite_token: "VARCHAR(64) NULL",
  };
  for (const column of wanted) {
    if (existing.has(column)) {
      console.log("skip column (exists):", column);
      continue;
    }
    await conn.query(`ALTER TABLE parent_accounts ADD COLUMN ${column} ${types[column]}`);
    console.log("added column:", column);
  }

  // 3. Extend the status enum with the invite-lifecycle values.
  const statuses = await enumValues(conn, "parent_accounts", "status");
  const lifecycle = ["Pending", "Verified", "Active", "Inactive", "Suspended"];
  if (lifecycle.every((v) => statuses.has(v))) {
    console.log("skip status enum (already current)");
  } else {
    // Keep any pre-existing value that is not in the lifecycle list so no
    // account is silently coerced to a different status.
    const merged = [...new Set([...statuses, ...lifecycle])];
    await conn.query(
      `ALTER TABLE parent_accounts MODIFY status ENUM(${merged.map((v) => `'${v}'`).join(",")})
       NOT NULL DEFAULT 'Pending'`,
    );
    console.log("status enum ->", merged.join(", "));
  }

  // 4. Seed permissions for existing links so nobody silently loses access:
  //    fees and attendance open (as before), results and documents closed.
  const [seeded] = await conn.query(
    `INSERT INTO parent_child_permissions (parent_id, admission_no, can_view_fees, can_view_results, can_view_attendance, can_view_documents, granted_by)
     SELECT l.parent_id, l.admission_no, 1, 0, 1, 0, 'Migration'
       FROM parent_student_links l
      LEFT JOIN parent_child_permissions p
        ON p.parent_id = l.parent_id AND p.admission_no = l.admission_no
      WHERE p.id IS NULL`,
  );
  console.log("seeded permissions for existing links:", seeded.affectedRows);

  await conn.end();
  console.log("parent accounts schema applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});