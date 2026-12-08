const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const mysql = require("mysql2/promise");
const env = Object.fromEntries(fs.readFileSync(".env.local", "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("#") && line.includes("=")).map((line) => {
  const split = line.indexOf("=");
  return [line.slice(0, split), line.slice(split + 1).replace(/^['"]|['"]$/g, "")];
}));
(async () => {
  const connection = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD || "", database: env.DB_NAME });
  try {
    const [columns] = await connection.query("SHOW COLUMNS FROM staff_card_credentials LIKE 'barcode_code'");
    if (!columns.length) await connection.query("ALTER TABLE staff_card_credentials ADD COLUMN barcode_code CHAR(18) NULL UNIQUE AFTER card_id");
    const [staffColumns] = await connection.query("SHOW COLUMNS FROM staff LIKE 'current_barcode_code'");
    if (!staffColumns.length) await connection.query("ALTER TABLE staff ADD COLUMN current_barcode_code CHAR(18) NULL UNIQUE AFTER employee_id");
    const [missing] = await connection.query("SELECT id FROM staff_card_credentials WHERE status='Active' AND barcode_code IS NULL ORDER BY id");
    for (const card of missing) {
      for (;;) {
        try {
          await connection.query("UPDATE staff_card_credentials SET barcode_code=? WHERE id=?", [`EFSTF-${randomBytes(6).toString("hex").toUpperCase()}`, card.id]);
          break;
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
        }
      }
    }
    await connection.query(`UPDATE staff s JOIN (
      SELECT c.staff_id, c.barcode_code FROM staff_card_credentials c
      JOIN (SELECT staff_id, MAX(id) AS latest_id FROM staff_card_credentials
            WHERE status='Active' AND barcode_code IS NOT NULL GROUP BY staff_id) latest ON latest.latest_id=c.id
    ) active_card ON active_card.staff_id=s.id
    SET s.current_barcode_code=active_card.barcode_code
    WHERE s.current_barcode_code IS NULL OR s.current_barcode_code<>active_card.barcode_code`);
    const [unassigned] = await connection.query("SELECT id FROM staff WHERE current_barcode_code IS NULL ORDER BY id");
    for (const member of unassigned) {
      for (;;) {
        try {
          await connection.query("UPDATE staff SET current_barcode_code=? WHERE id=?", [`EFSTF-${randomBytes(6).toString("hex").toUpperCase()}`, member.id]);
          break;
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
        }
      }
    }
    await connection.query(fs.readFileSync("database/staff-barcode-attendance-schema.sql", "utf8"));
    console.log("Staff barcode attendance table is ready.");
  }
  finally { await connection.end(); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
