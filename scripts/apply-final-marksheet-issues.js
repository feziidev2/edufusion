const { readFileSync } = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

async function apply() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  try {
    const schema = path.join(__dirname, "../database/final-marksheet-issues-schema.sql");
    await connection.query(readFileSync(schema, "utf8"));
    console.log("Final marksheet issuance table is ready.");
  } finally {
    await connection.end();
  }
}

apply().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

