/**
 * Moves existing uploads into per-campus folders (idempotent).
 *
 *   storage/behavior-evidence/<file>        -> uploads/<student campus>/behavior-evidence/<file>
 *   storage/staff-documents/<id>/<file>     -> uploads/<staff campus>/staff-documents/<id>/<file>
 *   storage/live-recordings/<file>          -> uploads/<class campus>/live-recordings/<file>
 *   storage/student-card-designs/<file>     -> uploads/<design campus>/student-card-designs/<file>
 *   storage/lms-assets/<file>               -> uploads/<default campus>/lms-assets/<file>
 *
 * Also creates the uploads folder for every active campus. Database backups
 * (storage/db-backups) and files already in uploads/ are left untouched.
 *
 * Run: node --env-file=.env.local scripts/migrate-uploads-to-campuses.js
 */
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

const ROOT = process.cwd();
const UPLOADS = path.join(ROOT, "uploads");
const STORAGE = path.join(ROOT, "storage");
const FALLBACK = "All Campuses";

function safeSegment(value) {
  const name = String(value ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return !name || name === "." || name === ".." ? FALLBACK : name;
}

function campusRoot(name) {
  return path.join(UPLOADS, safeSegment(name || FALLBACK));
}

function moveFile(source, target) {
  if (!fs.existsSync(source)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    console.log("  skip (already moved) " + path.relative(ROOT, source));
    return;
  }
  try {
    fs.renameSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
    fs.unlinkSync(source);
  }
  console.log("  move " + path.relative(ROOT, source) + " -> " + path.relative(ROOT, target));
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
}

function removeEmptyDir(dir) {
  if (!fs.existsSync(dir)) return;
  try {
    if (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // ignore
  }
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
    const [campusRows] = await connection.query("SELECT name, status FROM campuses WHERE name IS NOT NULL AND name <> '' ORDER BY id");
    const activeNames = campusRows.filter((row) => String(row.status || "").toLowerCase() !== "archived").map((row) => row.name);
    const allNames = campusRows.map((row) => row.name);
    const fallbackCampus = activeNames.includes("Main Campus") ? "Main Campus" : activeNames[0] || allNames[0] || "Main Campus";

    console.log("Campuses:");
    for (const name of activeNames) {
      fs.mkdirSync(campusRoot(name), { recursive: true });
      console.log("  folder uploads/" + safeSegment(name));
    }

    // 1. Behavior evidence -> student campus
    {
      const [rows] = await connection.query(
        "SELECT attachment_path AS file, campus FROM behavior_incidents WHERE attachment_path IS NOT NULL AND attachment_path <> ''",
      );
      const map = new Map(rows.map((row) => [String(row.file), row.campus || fallbackCampus]));
      for (const file of listFiles(path.join(STORAGE, "behavior-evidence"))) {
        moveFile(path.join(STORAGE, "behavior-evidence", file), path.join(campusRoot(map.get(file) || fallbackCampus), "behavior-evidence", file));
      }
      removeEmptyDir(path.join(STORAGE, "behavior-evidence"));
    }

    // 2. Staff documents -> staff campus
    {
      const [rows] = await connection.query("SELECT id, campus FROM staff");
      const map = new Map(rows.map((row) => [String(row.id), row.campus || fallbackCampus]));
      const base = path.join(STORAGE, "staff-documents");
      if (fs.existsSync(base)) {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const staffId = entry.name;
          const campus = map.get(staffId) || fallbackCampus;
          for (const file of listFiles(path.join(base, staffId))) {
            moveFile(
              path.join(base, staffId, file),
              path.join(campusRoot(campus), "staff-documents", safeSegment(staffId), file),
            );
          }
          removeEmptyDir(path.join(base, staffId));
        }
        removeEmptyDir(base);
      }
    }

    // 3. Live recordings -> live class campus
    {
      const [rows] = await connection.query(
        `SELECT r.stored_name AS file, c.campus AS campus
           FROM live_class_recordings r
           LEFT JOIN live_classes c ON c.id = r.class_id`,
      );
      const map = new Map(rows.map((row) => [String(row.file), row.campus || fallbackCampus]));
      for (const file of listFiles(path.join(STORAGE, "live-recordings"))) {
        moveFile(path.join(STORAGE, "live-recordings", file), path.join(campusRoot(map.get(file) || fallbackCampus), "live-recordings", file));
      }
      removeEmptyDir(path.join(STORAGE, "live-recordings"));
    }

    // 4. Card design images -> design campus
    {
      const [rows] = await connection.query(
        `SELECT a.filename AS file, d.campus AS campus
           FROM student_card_designs d
           JOIN student_card_design_assets a ON a.id IN (d.front_asset_id, d.back_asset_id)`,
      );
      const map = new Map();
      for (const row of rows) if (!map.has(String(row.file))) map.set(String(row.file), row.campus || fallbackCampus);
      for (const file of listFiles(path.join(STORAGE, "student-card-designs"))) {
        moveFile(path.join(STORAGE, "student-card-designs", file), path.join(campusRoot(map.get(file) || fallbackCampus), "student-card-designs", file));
      }
      removeEmptyDir(path.join(STORAGE, "student-card-designs"));
    }

    // 5. LMS assets have no campus column -> default campus folder
    {
      for (const file of listFiles(path.join(STORAGE, "lms-assets"))) {
        moveFile(path.join(STORAGE, "lms-assets", file), path.join(campusRoot(fallbackCampus), "lms-assets", file));
      }
      removeEmptyDir(path.join(STORAGE, "lms-assets"));
    }

    console.log("Migration complete. Legacy files remaining under storage/:");
    for (const entry of fs.readdirSync(STORAGE, { withFileTypes: true })) {
      if (entry.isDirectory()) console.log("  storage/" + entry.name + " (" + listFiles(path.join(STORAGE, entry.name)).length + " files)");
    }
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error);
  process.exit(1);
});
