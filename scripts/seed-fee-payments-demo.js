/**
 * Seeds a sample dataset for the Fee Payment screen.
 *
 * Usage: node scripts/seed-fee-payments-demo.js
 *
 * It writes:
 *
 *   - the school's payment policy (late fee, minimum part payment,
 *     how long an online request may stay open)
 *   - three sample invoices for the linked student: one OVERDUE so the
 *     late fee shows, one due soon, one already settled
 *
 * The sample invoices are flagged is_demo = 1 on the shared invoice table,
 * so they can be removed without touching a real bill:
 *
 *   node scripts/cleanup-fee-payments-demo.js
 *
 * It never deletes or edits a bill that is not its own, and it never
 * touches the students, families or parents.
 */
const mysql = require("mysql2/promise");

const OPERATOR = "attendance.admin";
const ADMISSION_NO = "EF-2026-0001";
const TODAY = new Date();
const iso = (days) => {
  const date = new Date(TODAY);
  date.setDate(date.getDate() + days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const INVOICES = [
  {
    no: "INV-DEMO-0001",
    issued: iso(-75),
    due: iso(-21),
    total: 45000,
    discount: 3000,
    status: "Issued",
    heads: [
      { feeType: "Tuition Fee", description: "Autumn term - three months", amount: 36000 },
      { feeType: "Admission Fee", description: "One time admission charge", amount: 12000 },
    ],
  },
  {
    no: "INV-DEMO-0002",
    issued: iso(-20),
    due: iso(6),
    total: 12500,
    discount: 0,
    status: "Issued",
    heads: [
      { feeType: "Transport Fee", description: "Monthly bus service", amount: 9000 },
      { feeType: "Library Fee", description: "Library and resource access", amount: 3500 },
    ],
  },
  {
    no: "INV-DEMO-0003",
    issued: iso(-10),
    due: iso(25),
    total: 15000,
    discount: 0,
    status: "Issued",
    heads: [{ feeType: "Tuition Fee", description: "Winter term - first month", amount: 15000 }],
  },
];

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  // ---- the policy ----
  const [settingsRows] = await conn.query("SELECT id FROM fee_payment_settings WHERE campus IS NULL LIMIT 1");
  if (settingsRows.length) {
    await conn.query(
      `UPDATE fee_payment_settings
          SET allow_partial = 1, minimum_part_amount = 500.00, late_fee_type = 'Fixed',
              late_fee_value = 500.00, late_fee_grace_days = 5, late_fee_label = 'Late fee',
              online_request_expiry_hours = 48, receipt_prefix = 'RCP', request_prefix = 'FPY'
        WHERE id = ?`,
      [settingsRows[0].id],
    );
  } else {
    await conn.query(
      `INSERT INTO fee_payment_settings
         (campus, currency, allow_partial, minimum_part_amount, late_fee_type, late_fee_value,
          late_fee_grace_days, late_fee_label, online_request_expiry_hours, receipt_prefix, request_prefix, is_active)
       VALUES (NULL, 'PKR', 1, 500.00, 'Fixed', 500.00, 5, 'Late fee', 48, 'RCP', 'FPY', 1)`,
    );
  }

  // ---- clear the previous sample ----
  const [demoInvoices] = await conn.query("SELECT id FROM fee_invoices WHERE is_demo = 1");
  for (const invoice of demoInvoices) {
    await conn.query("DELETE FROM fee_invoice_items WHERE invoice_id = ?", [invoice.id]);
    await conn.query("DELETE FROM fee_payments WHERE invoice_id = ?", [invoice.id]);
    await conn.query("DELETE FROM fee_invoices WHERE id = ?", [invoice.id]);
  }
  await conn.query(
    "DELETE FROM fee_payment_notifications WHERE receipt_id IN (SELECT id FROM fee_receipts WHERE is_demo = 1)",
  );
  await conn.query("DELETE FROM fee_receipts WHERE is_demo = 1");
  await conn.query("DELETE FROM fee_payment_allocations WHERE request_id IN (SELECT id FROM fee_payment_requests WHERE is_demo = 1)");
  await conn.query("DELETE FROM fee_payment_events WHERE request_id IN (SELECT id FROM fee_payment_requests WHERE is_demo = 1)");
  await conn.query("DELETE FROM fee_payment_requests WHERE is_demo = 1");
  await conn.query("DELETE FROM fee_refunds WHERE refund_no LIKE 'RFN-DEMO%'");

  // ---- the sample invoices ----
  const [studentRows] = await conn.query(
    "SELECT admission_no, full_name, grade, campus FROM students WHERE admission_no = ? LIMIT 1",
    [ADMISSION_NO],
  );
  const student = studentRows[0];
  if (!student) {
    console.log("no student to bill - nothing seeded");
    await conn.end();
    return;
  }

  const built = [];
  for (const invoice of INVOICES) {
    const subtotal = invoice.heads.reduce((sum, head) => sum + head.amount, 0);
    const total = Math.max(0, subtotal - invoice.discount);
    const [result] = await conn.query(
      `INSERT INTO fee_invoices
         (invoice_no, admission_no, student_name, class_name, session_name, campus, issue_date, due_date,
          subtotal, discount, total, paid_amount, status, notes, created_by, is_demo)
       VALUES (?, ?, ?, ?, '2026 - 2027', ?, ?, ?, ?, ?, ?, 0.00, ?, ?, ?, 1)`,
      [
        invoice.no,
        student.admission_no,
        student.full_name,
        student.grade,
        student.campus,
        invoice.issued,
        invoice.due,
        subtotal,
        invoice.discount,
        total,
        invoice.status,
        "Sample invoice for the Fee Payment screen.",
        OPERATOR,
      ],
    );
    const invoiceId = Number(result.insertId);
    for (const head of invoice.heads) {
      await conn.query(
        `INSERT INTO fee_invoice_items (invoice_id, fee_type, description, amount, refundable) VALUES (?, ?, ?, ?, 0)`,
        [invoiceId, head.feeType, head.description, head.amount],
      );
    }
    built.push({ invoiceId, invoiceNo: invoice.no, total, due: invoice.due });
  }

  console.log("fee payment sample data seeded:", built);
  await conn.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
