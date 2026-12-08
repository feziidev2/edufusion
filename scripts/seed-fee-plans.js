/**
 * Seeds the fee plan the monthly billing run reads.
 *
 * Usage: node scripts/seed-fee-plans.js
 *
 * A plan says what a class is charged, from when, and with what tax. The
 * billing preview loads it, and a class with NO plan is an error the
 * accountant has to fix - so the sample deliberately leaves one class
 * without a plan, to show that rule working.
 *
 * Every row it writes is removed by:
 *   node scripts/cleanup-fee-plans.js
 */
const mysql = require("mysql2/promise");

const OPERATOR = "attendance.admin";

const PLANS = [
  { campus: "Main Campus", session: "2026 - 2027", className: "Nursery", section: null, feeHead: "Tuition Fee", chargeType: "Tuition", amount: 15000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 0, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Nursery", section: null, feeHead: "Transport Fee", chargeType: "Transport", amount: 9000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 1, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 5", section: null, feeHead: "Tuition Fee", chargeType: "Tuition", amount: 18000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 0, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 5", section: null, feeHead: "Transport Fee", chargeType: "Transport", amount: 9000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 1, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 5", section: null, feeHead: "Library Fee", chargeType: "Library", amount: 2000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 0, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 6", section: null, feeHead: "Tuition Fee", chargeType: "Tuition", amount: 19000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 0, taxName: "", taxRate: 0 },
  // An early-bird discount on Grade 6, effective from a date: the plan says
  // WHEN the amount applies, and the preview uses that date.
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 6", section: null, feeHead: "Tuition Fee (early bird)", chargeType: "Tuition", amount: 17500, frequency: "Monthly", from: "2026-07-01", to: "2026-10-31", transport: 0, taxName: "", taxRate: 0 },
  { campus: "Main Campus", session: "2026 - 2027", className: "Grade 7", section: null, feeHead: "Tuition Fee", chargeType: "Tuition", amount: 20000, frequency: "Monthly", from: "2026-07-01", to: null, transport: 0, taxName: "Service Tax", taxRate: 5 },
];

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  // Clear the previous sample plans.
  await conn.query("DELETE FROM fee_plans WHERE created_by = ?", [OPERATOR]);

  for (const plan of PLANS) {
    await conn.query(
      `INSERT INTO fee_plans
         (campus, session_name, class_name, section_name, fee_head, charge_type, amount, frequency,
          effective_from, effective_to, include_transport, tax_name, tax_rate, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        plan.campus,
        plan.session,
        plan.className,
        plan.section,
        plan.feeHead,
        plan.chargeType,
        plan.amount,
        plan.frequency,
        plan.from,
        plan.to,
        plan.transport,
        plan.taxName || null,
        plan.taxRate,
        OPERATOR,
      ],
    );
  }

  const [rows] = await conn.query("SELECT class_name AS className, fee_head AS feeHead, amount FROM fee_plans ORDER BY class_name, fee_head");
  console.log("fee plans seeded:", rows.length);
  console.log(JSON.stringify(rows));
  await conn.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
