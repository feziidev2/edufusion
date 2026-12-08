/** Assign a unique saved barcode to legacy staff without changing issued codes. */
const { randomBytes } = require("node:crypto");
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
    await connection.beginTransaction();
    const [staff] = await connection.query(
      `SELECT s.id,(SELECT c.barcode_code FROM staff_card_credentials c
        WHERE c.staff_id=s.id AND c.status='Active' AND c.barcode_code IS NOT NULL
        ORDER BY c.id DESC LIMIT 1) AS activeCode
       FROM staff s WHERE s.current_barcode_code IS NULL OR s.current_barcode_code=''
       ORDER BY s.id FOR UPDATE`,
    );
    for (const member of staff) {
      let saved = false;
      for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
        const code = member.activeCode || `EFSTF-${randomBytes(6).toString("hex").toUpperCase()}`;
        try {
          await connection.query("UPDATE staff SET current_barcode_code=? WHERE id=?", [code, member.id]);
          saved = true;
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
        }
      }
      if (!saved) throw new Error(`Could not generate a unique barcode for staff ${member.id}.`);
    }
    await connection.commit();
    console.log(`Assigned ${staff.length} missing staff barcode(s). Existing codes were preserved.`);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.end();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
