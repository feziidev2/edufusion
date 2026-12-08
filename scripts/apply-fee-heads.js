/**
 * Brings fee_types in line with the fee heads the PRD describes:
 *
 *   "head name*, code*, category*, recurring/one-time*, revenue/liability
 *    account mapping*, refundable flag, optional/mandatory, late-fee
 *    applicability aur Active status. Save > fee structures mein available.
 *    Tuition, admission, transport, exam aur refundable security distinct
 *    heads hon. Used head archive ho; historical invoices apna
 *    label/version rakhein."
 *
 * What this does:
 *
 *   fee_types            -> code, category, recurring, account_type,
 *                           account, refundable, charge_scope,
 *                           late_fee_applicable, Archived status,
 *                           archived_at/by
 *   fee_charges          -> head_code, so a charge carries the identity of
 *                           the head it billed, not just today's label
 *   seed                 -> the Security Deposit head, distinct from
 *                           tuition/admission/transport/exam
 *
 * Usage: node scripts/apply-fee-heads.js
 *
 * Safe to re-run. Existing rows are mapped, never dropped.
 */
const mysql = require("mysql2/promise");

async function addColumn(conn, table, column, definition) {
  const [rows] = await conn.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
  if (rows.length) return false;
  await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  console.log(`added: ${table}.${column}`);
  return true;
}

/** A short unique code for a head, from its name, lives in the backfill below. */

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  /* ---------------- the columns the heads carry ---------------- */
  await addColumn(conn, "fee_types", "code", "VARCHAR(30) NULL");
  await addColumn(conn, "fee_types", "category", "ENUM('Tuition', 'Admission', 'Transport', 'Examination', 'Library', 'Security', 'Activity', 'Other') NULL");
  await addColumn(conn, "fee_types", "recurring", "ENUM('Recurring', 'One-time') NULL");
  await addColumn(conn, "fee_types", "account_type", "ENUM('Revenue', 'Liability') NOT NULL DEFAULT 'Revenue'");
  await addColumn(conn, "fee_types", "account", "VARCHAR(60) NOT NULL DEFAULT 'Fee Income'");
  await addColumn(conn, "fee_types", "refundable", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumn(conn, "fee_types", "charge_scope", "ENUM('Mandatory', 'Optional') NOT NULL DEFAULT 'Mandatory'");
  await addColumn(conn, "fee_types", "late_fee_applicable", "TINYINT(1) NOT NULL DEFAULT 0");
  await addColumn(conn, "fee_types", "archived_at", "DATETIME NULL");
  await addColumn(conn, "fee_types", "archived_by", "VARCHAR(120) NULL");

  /* ---------------- historical invoices keep their label ---------------- */
  await addColumn(conn, "fee_charges", "head_code", "VARCHAR(30) NULL");

  /* ---------------- status gains Archived ---------------- */
  const [statusCol] = await conn.query("SHOW COLUMNS FROM fee_types LIKE 'status'");
  const statusType = statusCol[0] ? String(statusCol[0].Type) : "";
  if (!/Archived/.test(statusType)) {
    await conn.query(
      "ALTER TABLE fee_types MODIFY COLUMN status ENUM('Active', 'Inactive', 'Archived') NOT NULL DEFAULT 'Active'",
    );
    console.log("changed: fee_types.status (Archived added)");
  }

  /* ---------------- backfill the existing heads ---------------- */
  const categories = [
    [/tuition/i, "Tuition"],
    [/admission/i, "Admission"],
    [/transport/i, "Transport"],
    [/exam/i, "Examination"],
    [/library/i, "Library"],
    [/security|deposit/i, "Security"],
    [/trip|activity|sports|club/i, "Activity"],
  ];
  const recurringHead = /tuition|transport/i;

  const [heads] = await conn.query("SELECT id, name, campus, code, category, recurring, account_type, account, refundable, charge_scope, late_fee_applicable FROM fee_types");
  const usedCodes = new Set(heads.map((row) => row.code).filter(Boolean));
  let backfilled = 0;

  for (const head of heads) {
    const sets = [];
    const values = [];

    if (!head.code) {
      const nextCode = () => {
        const words = head.name.toUpperCase().replace(/[^A-Z ]/g, "").split(/\s+/).filter(Boolean);
        let base = words.length >= 3 ? words[0][0] + words[1][0] + words[2][0] : words.map((w) => w[0]).join("").padEnd(3, words[0][0]);
        base = base.slice(0, 3);
        let code = base;
        let n = 2;
        while (usedCodes.has(code)) {
          code = `${base}${n}`;
          n += 1;
        }
        usedCodes.add(code);
        return code;
      };
      sets.push("code = ?");
      values.push(nextCode());
    }
    if (!head.category) {
      sets.push("category = ?");
      values.push(categories.find(([pattern]) => pattern.test(head.name))?.[1] ?? "Other");
    }
    if (!head.recurring) {
      sets.push("recurring = ?");
      values.push(recurringHead.test(head.name) ? "Recurring" : "One-time");
    }
    if (/security|deposit/i.test(head.name)) {
      sets.push("account_type = 'Liability'", "account = 'Security Deposits Held'", "refundable = 1");
    }
    if (/library/i.test(head.name)) {
      sets.push("charge_scope = 'Optional'");
    }
    if (recurringHead.test(head.name)) {
      sets.push("late_fee_applicable = 1");
    }

    if (!sets.length) continue;
    values.push(head.id);
    await conn.query(`UPDATE fee_types SET ${sets.join(", ")} WHERE id = ?`, values);
    backfilled += 1;
  }

  /* the code column now holds a value everywhere */
  const [missing] = await conn.query("SELECT COUNT(*) AS n FROM fee_types WHERE code IS NULL OR code = ''");
  if (Number(missing[0].n) === 0) {
    const [dupCodes] = await conn.query("SELECT campus, code, COUNT(*) n FROM fee_types GROUP BY campus, code HAVING n > 1");
    if (!dupCodes.length) {
      const [idx] = await conn.query("SHOW INDEX FROM fee_types WHERE Key_name = 'uq_fee_types_code'");
      if (!idx.length) {
        await conn.query("ALTER TABLE fee_types ADD UNIQUE KEY uq_fee_types_code (campus, code)");
        console.log("added unique key: fee_types (campus, code)");
      }
    }
  }

  if (backfilled) console.log(`backfilled: ${backfilled} existing head(s)`);

  /* ---------------- the distinct heads the school bills for ---------------- */
  const SEED = [
    { name: "Security Deposit", campus: "Main Campus", description: "Refundable security deposit, held as a liability",
      code: "SEC", category: "Security", recurring: "One-time", liability: true },
  ];
  for (const seed of SEED) {
    const [existing] = await conn.query("SELECT id FROM fee_types WHERE name = ? AND campus = ?", [seed.name, seed.campus]);
    if (existing.length) continue;
    await conn.query(
      `INSERT INTO fee_types (name, campus, description, status, category, recurring, account_type, account,
                              refundable, charge_scope, late_fee_applicable, code)
       VALUES (?, ?, ?, 'Active', ?, ?, 'Liability', 'Security Deposits Held', 1, 'Mandatory', 0, ?)`,
      [seed.name, seed.campus, seed.description, seed.category, seed.recurring, seed.code],
    );
    console.log(`seeded head: ${seed.name}`);
  }

  await conn.end();
  console.log("fee heads model applied.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
