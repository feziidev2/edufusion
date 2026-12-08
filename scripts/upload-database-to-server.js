/**
 * Uploads the combined schema bundle to a remote MySQL server.
 *
 * Usage A - interactive (credentials asked in the terminal):
 *   node scripts/upload-database-to-server.js
 *
 * Usage B - non-interactive (CI / scripts):
 *   DB_HOST=1.2.3.4 DB_PORT=3306 DB_USER=root DB_PASS=secret DB_NAME=schoollms \
 *     node scripts/upload-database-to-server.js
 *
 * Behaviour:
 *   - creates the database if missing (utf8mb4 / utf8mb4_unicode_ci)
 *   - applies database/schoollms-full-schema.sql (all CREATE TABLE + seed INSERTs)
 *   - foreign key checks are disabled while loading, then re-enabled
 */
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const mysql = require("mysql2/promise");

const BUNDLE = path.join(__dirname, "..", "database", "schoollms-full-schema.sql");

async function ask(question, { hidden = false } = {}) {
  // Interactive TTY: hide the typed password. Non-TTY (piped input): plain read.
  if (hidden && process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = () => {};
    process.stdout.write(question);
    const answer = await new Promise((resolve) => rl.question("", resolve));
    process.stdout.write("\n");
    rl.close();
    return answer;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer.trim();
}

async function resolveConfig() {
  const env = {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASS ?? process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  };

  const missing = ["host", "port", "user", "password", "database"].filter((k) => !env[k]);
  if (missing.length && !process.stdin.isTTY) {
    throw new Error(
      `Missing ${missing.join(", ")}. Provide them as env vars (DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME) or run this script from an interactive terminal.`
    );
  }

  return {
    host: env.host || (await ask("MySQL host (e.g. 103.x.x.x or 127.0.0.1): ")),
    port: Number(env.port || (await ask("MySQL port [3306]: ")) || 3306),
    user: env.user || (await ask("MySQL user [root]: ")) || "root",
    password: env.password ?? (await ask("MySQL password: ", { hidden: true })),
    database: env.database || (await ask("Database name [schoollms]: ")) || "schoollms",
  };
}

(async () => {
  if (!fs.existsSync(BUNDLE)) {
    console.error(`Bundle not found: ${BUNDLE}`);
    console.error("Run: node scripts/build-database-bundle.js");
    process.exit(1);
  }

  const sql = fs.readFileSync(BUNDLE, "utf8");
  const cfg = await resolveConfig();
  const conn = await mysql.createConnection({
    ...cfg,
    multipleStatements: true,
    connectTimeout: 20000,
  });

  console.log(`Connected to ${cfg.host}:${cfg.port} as ${cfg.user}`);

  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await conn.query(`USE \`${cfg.database}\``);
  console.log(`Database \`${cfg.database}\` ready`);

  // The bundle already wraps the load with FOREIGN_KEY_CHECKS = 0 / 1.
  await conn.query(sql);
  console.log("Schema bundle applied");

  const [tables] = await conn.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
    [cfg.database]
  );
  console.log(`Tables in \`${cfg.database}\`: ${tables.length}`);
  console.log(tables.map((t) => `  - ${t.name}`).join("\n"));

  await conn.end();
  console.log("Upload complete.");
})().catch((err) => {
  console.error("Upload failed:", err.code || "", err.message);
  process.exit(1);
});
