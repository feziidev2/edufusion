const fs = require("node:fs");
const mysql = require("mysql2/promise");

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const split = line.indexOf("=");
      return [line.slice(0, split), line.slice(split + 1).replace(/^['"]|['"]$/g, "")];
    }),
);

async function main() {
  const connection = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD || "",
    database: env.DB_NAME,
    multipleStatements: true,
  });
  await connection.query(fs.readFileSync("database/staff-id-cards-schema.sql", "utf8"));
  const [rows] = await connection.query(
    `SELECT s.id,s.employee_id AS employeeId,
            TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
            COALESCE(p.photo_data,'') AS photo,s.designation,
            COALESCE(d.name,'Unassigned') AS department,s.campus,s.status,
            EXISTS(SELECT 1 FROM staff_card_credentials c
                   WHERE c.staff_id=s.id AND c.status='Active' AND c.valid_until>=CURDATE()) AS activeCard
     FROM staff s LEFT JOIN departments d ON d.id=s.department_id
     LEFT JOIN staff_profiles p ON p.staff_id=s.id ORDER BY s.employee_id`,
  );
  await connection.end();
  console.log(`Staff card tables are ready (${rows.length} staff record(s) available).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
