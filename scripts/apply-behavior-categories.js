/**
 * Manage Student Behavior > Behavior Categories schema.
 *
 *   "Name*, positive/concern type*, default severity/points,
 *    allowed roles aur follow-up requirement > Save. Used category
 *    archive; default points update old incidents ke points na
 *    badle."
 *
 * Extends the seeded behavior_categories table:
 *   default_severity / default_points  - picked up by Behavior
 *                                        Recording when the teacher
 *                                        leaves the field empty
 *   allowed_roles (CSV)                - who may record with it
 *   followup_required                  - forces a follow-up flag
 *
 * Old incidents keep their own category-name/tone/points snapshots -
 * category changes never rewrite them. Used categories are archived,
 * never deleted.
 *
 * Idempotent: safe to run twice.
 * Usage: node scripts/apply-behavior-categories.js
 */
const mysql = require("mysql2/promise");

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    "SELECT COUNT(*) n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, column],
  );
  return Number(rows[0].n) > 0;
}

(async () => {
  const conn = await mysql.createConnection({
    host: "127.0.0.1",
    user: "root",
    password: process.env.DB_PASSWORD || "",
    database: "schoollms",
    dateStrings: true,
  });

  if (!(await columnExists(conn, "behavior_categories", "default_severity"))) {
    await conn.query(
      "ALTER TABLE behavior_categories ADD COLUMN default_severity ENUM('Low','Medium','High','Critical') NOT NULL DEFAULT 'Low' AFTER tone",
    );
    console.log("behavior_categories.default_severity added");
  }
  if (!(await columnExists(conn, "behavior_categories", "default_points"))) {
    await conn.query(
      "ALTER TABLE behavior_categories ADD COLUMN default_points INT NOT NULL DEFAULT 0 AFTER default_severity",
    );
    console.log("behavior_categories.default_points added");
  }
  if (!(await columnExists(conn, "behavior_categories", "allowed_roles"))) {
    await conn.query(
      "ALTER TABLE behavior_categories ADD COLUMN allowed_roles VARCHAR(120) NOT NULL DEFAULT 'admin,staff' AFTER default_points",
    );
    console.log("behavior_categories.allowed_roles added");
  }
  if (!(await columnExists(conn, "behavior_categories", "followup_required"))) {
    await conn.query(
      "ALTER TABLE behavior_categories ADD COLUMN followup_required TINYINT NOT NULL DEFAULT 0 AFTER allowed_roles",
    );
    console.log("behavior_categories.followup_required added");
  }

  if (!(await columnExists(conn, "behavior_categories", "updated_at"))) {
    await conn.query(
      "ALTER TABLE behavior_categories ADD COLUMN updated_at DATETIME NULL AFTER created_at",
    );
    console.log("behavior_categories.updated_at added");
  }

  const [cats] = await conn.query("SELECT id, name, tone, default_severity, default_points, allowed_roles, is_active FROM behavior_categories ORDER BY id");
  console.log(JSON.stringify(cats, null, 1));
  await conn.end();
  console.log("behavior categories applied.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
