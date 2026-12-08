/**
 * Backfill the campuses registry (PRD module 38).
 *
 * Existing tables store campus as free-text VARCHAR columns. This scans every
 * table that has a `campus` column and registers each distinct value so the
 * registry reconciles with historical data. Idempotent — safe to re-run.
 *
 * Run: node scripts/backfill-campuses.js
 */
const mysql = require("mysql2/promise");

// Plain node does not read .env.local — load it so DB creds match the app.
try {
  const env = require("fs").readFileSync(require("path").join(__dirname, "..", ".env.local"), "utf8");
  for (const line of env.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trim().startsWith("#")) {
      const key = line.slice(0, index).trim();
      if (!(key in process.env)) process.env[key] = line.slice(index + 1).trim();
    }
  }
} catch { /* fall back to defaults below */ }

// No namedPlaceholders: this script binds positionally with `?`.
const STATUS = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD ?? "", database: process.env.DB_NAME };

/** MAIN, MAIN2, MAIN3... never collides with an existing code. */
function makeCode(name, taken) {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 12) || "CAMPUS";
  let code = base.slice(0, 20);
  let n = 2;
  while (taken.has(code)) code = `${base.slice(0, 17)}${n++}`;
  taken.add(code);
  return code;
}

(async () => {
  const conn = await mysql.createConnection(STATUS);
  try {
    const [tables] = await conn.query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'campus'`,
      [process.env.DB_NAME],
    );
    if (!tables.length) {
      console.log("No campus columns found — nothing to backfill.");
      return;
    }

    const values = new Set();
    for (const { t, c } of tables) {
      const [rows] = await conn.query(`SELECT DISTINCT \`${c}\` AS v FROM \`${t}\` WHERE \`${c}\` IS NOT NULL AND \`${c}\` <> ''`);
      for (const row of rows) values.add(String(row.v).trim());
    }

    const [existing] = await conn.query(`SELECT name FROM campuses`);
    const [codeRows] = await conn.query(`SELECT code FROM campuses`);
    const taken = new Set(codeRows.map((r) => r.code));
    const known = new Set(existing.map((r) => r.name));

    let inserted = 0;
    for (const name of [...values].sort()) {
      if (known.has(name)) continue;
      // Last-wins on a name/code clash: the registry is a deduplicating view.
      await conn.query(`INSERT IGNORE INTO campuses (code, name, status, sort_order) VALUES (?, ?, 'Active', 99)`, [makeCode(name, taken), name]);
      inserted++;
      console.log(`  + registered campus: ${name}`);
    }

    console.log(`\nScanned ${tables.length} column(s) across tables: ${tables.map(({ t }) => t).join(", ")}`);
    console.log(`Found ${values.size} distinct campus value(s); ${inserted} new row(s) inserted, ${values.size - inserted} already present.`);
  } catch (err) {
    console.error("Backfill failed:", err.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
})();
