const mysql = require("mysql2/promise");
(async () => {
  const c = await mysql.createConnection({ host: "127.0.0.1", user: "root", password: process.env.DB_PASSWORD || "", database: "schoollms", dateStrings: true });
  try {
    await c.query("ALTER TABLE exams ADD COLUMN coordinator VARCHAR(120) NOT NULL DEFAULT '' AFTER created_by");
    console.log("column added");
  } catch (e) {
    if (e.code === "ER_DUP_FIELDNAME") console.log("column already exists");
    else throw e;
  }
  const [cols] = await c.query("SHOW COLUMNS FROM exams");
  console.log(JSON.stringify(cols.map((x) => x.Field)));
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
