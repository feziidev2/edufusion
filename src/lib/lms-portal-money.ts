import { query } from "@/lib/db";
import type { PortalStudent } from "@/lib/lms-portal";

/**
 * The money, the attendance and the marks of one student.
 *
 * Everything here is read through the student's own admission number, so the
 * phone only ever answers with the figures of the student who signed in.
 * The numbers come from the same tables the web console reads — the invoice
 * is the invoice, the advance is the advance — so the desk and the phone
 * never disagree about a balance.
 */

type Row = Record<string, unknown>;

const number = (value: unknown) => Number(value || 0);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const dayOf = (value: unknown) => {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
};

/* ------------------------------------------------------------------ fees */

export type PortalFeeLine = {
  head: string;
  amount: number;
  discount: number;
  net: number;
  dueDate: string;
  serviceMonth: string;
};

export type PortalFeeInvoice = {
  id: number;
  invoiceNo: string;
  title: string;
  issueDate: string;
  dueDate: string;
  total: number;
  discount: number;
  paid: number;
  lateFee: number;
  balance: number;
  status: string;
  overdue: boolean;
  lines: PortalFeeLine[];
};

export type PortalFees = {
  currency: string;
  summary: {
    owedNow: number;
    lateFees: number;
    paidThisYear: number;
    walletCredit: number;
    unpaidCount: number;
  };
  invoices: PortalFeeInvoice[];
  payments: { id: number; amount: number; method: string; receivedAt: string; invoiceNo: string }[];
  /** The brothers and sisters of the same family, for the row of people. */
  family: { id: number; name: string; admissionNo: string; grade: string; section: string }[];
};

/** "Monthly Fee Of January" — the name a family would say out loud. */
function invoiceTitle(invoiceNo: string, charges: Row[]) {
  const first = charges.find((charge) => text(charge.fee_head)) || charges[0];
  if (!first) return `Fee Invoice ${invoiceNo}`;
  const head = text(first.fee_head) || "Fee";
  const month = text(first.service_month);
  if (/^\d{4}-\d{2}$/.test(month)) {
    const name = MONTHS[Number(month.slice(5, 7)) - 1] || "";
    return `${head} Of ${name}`;
  }
  return head;
}

/**
 * The fee book of one student: what is owed, what was paid this year, how
 * much of the money sits as credit, and every invoice behind those figures.
 */
export async function portalFees(student: PortalStudent): Promise<PortalFees> {
  const admission = student.admissionNo;

  const [invoices, charges, payments, advances, family] = await Promise.all([
    query<Row>(
      `SELECT id, invoice_no, issue_date, due_date, subtotal, discount, total, paid_amount, status, notes
         FROM fee_invoices
        WHERE admission_no = ? AND status <> 'Voided'
        ORDER BY issue_date DESC, id DESC
        LIMIT 60`,
      [admission],
    ),
    query<Row>(
      `SELECT id, invoice_id, fee_head, charge_type, service_month, amount, discount_amount, tax_amount, net_amount, due_date
         FROM fee_charges
        WHERE admission_no = ?
        ORDER BY service_period_start ASC, id ASC`,
      [admission],
    ),
    query<Row>(
      `SELECT p.id, p.invoice_id, p.amount, p.method, p.received_at, i.invoice_no
         FROM fee_payments p
         JOIN fee_invoices i ON i.id = p.invoice_id
        WHERE i.admission_no = ? AND p.status = 'Posted'
        ORDER BY p.received_at DESC
        LIMIT 60`,
      [admission],
    ),
    query<Row>(
      `SELECT a.id, a.amount, a.received_at,
              COALESCE((SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = a.id), 0) AS allocated
         FROM fee_advances a
        WHERE a.admission_no = ? AND a.status = 'Active'`,
      [admission],
    ),
    // The family of the student: the row of people the phone shows above
    // the numbers. A student with no family code simply has no row.
    query<Row>(
      `SELECT s.id, s.full_name, s.admission_no, s.grade, s.section
         FROM students s
        WHERE COALESCE(s.family_code, '') <> ''
          AND s.family_code = (SELECT family_code FROM students WHERE admission_no = ? LIMIT 1)
          AND s.admission_no <> ?
        ORDER BY s.full_name ASC
        LIMIT 12`,
      [admission, admission],
    ),
  ]);

  const chargesByInvoice = new Map<number, Row[]>();
  for (const charge of charges) {
    const key = Number(charge.invoice_id);
    const list = chargesByInvoice.get(key) || [];
    list.push(charge);
    chargesByInvoice.set(key, list);
  }

  const today = new Date().toISOString().slice(0, 10);
  let owedNow = 0;
  let lateFees = 0;
  let unpaidCount = 0;

  const list: PortalFeeInvoice[] = invoices.map((row) => {
    const id = Number(row.id);
    const mine = chargesByInvoice.get(id) || [];
    const total = number(row.total);
    const paid = number(row.paid_amount);
    const balance = Math.max(0, total - paid);
    const dueDate = dayOf(row.due_date);
    const status = text(row.status) || "Issued";
    const overdue = dueDate ? dueDate < today && balance > 0 : false;
    const lateFee = mine
      .filter((charge) => /late/i.test(text(charge.fee_head)))
      .reduce((sum, charge) => sum + number(charge.net_amount), 0);

    if (balance > 0) {
      owedNow += balance;
      unpaidCount += 1;
    }
    if (overdue) lateFees += lateFee;

    return {
      id,
      invoiceNo: text(row.invoice_no),
      title: invoiceTitle(text(row.invoice_no), mine),
      issueDate: dayOf(row.issue_date),
      dueDate,
      total,
      discount: number(row.discount),
      paid,
      lateFee,
      balance,
      status: overdue ? "Overdue" : status,
      overdue,
      lines: mine.map((charge) => ({
        head: text(charge.fee_head) || "Fee",
        amount: number(charge.amount),
        discount: number(charge.discount_amount),
        net: number(charge.net_amount),
        dueDate: dayOf(charge.due_date),
        serviceMonth: text(charge.service_month),
      })),
    };
  });

  const year = new Date().getFullYear();
  const paidThisYear = payments
    .filter((payment) => {
      const at = dayOf(payment.received_at);
      return at ? Number(at.slice(0, 4)) === year : false;
    })
    .reduce((sum, payment) => sum + number(payment.amount), 0);

  const walletCredit = advances.reduce(
    (sum, advance) => sum + Math.max(0, number(advance.amount) - number(advance.allocated)),
    0,
  );

  return {
    currency: "Rs",
    summary: { owedNow, lateFees, paidThisYear, walletCredit, unpaidCount },
    invoices: list,
    family: family.map((row) => ({
      id: Number(row.id),
      name: text(row.full_name),
      admissionNo: text(row.admission_no),
      grade: text(row.grade),
      section: text(row.section),
    })),
    payments: payments.slice(0, 12).map((payment) => ({
      id: Number(payment.id),
      amount: number(payment.amount),
      method: text(payment.method),
      receivedAt: dayOf(payment.received_at),
      invoiceNo: text(payment.invoice_no),
    })),
  };
}

/* ------------------------------------------------------------ attendance */

export type PortalAttendance = {
  monthLabel: string;
  present: number;
  absent: number;
  late: number;
  leave: number;
  unmarked: number;
  total: number;
  pct: number;
  days: { date: string; status: string; sessions: number }[];
};

/**
 * How the student has been showing up: the month in one line, and the last
 * few days in detail. A day with no record at all is left out — an unmarked
 * day is not an absent day.
 */
export async function portalAttendance(student: PortalStudent): Promise<PortalAttendance> {
  const rows = await query<Row>(
    `SELECT unit_date, status, COUNT(*) AS sessions
       FROM attendance_records
      WHERE person_type = 'Student' AND person_id = ?
        AND unit_date >= DATE_SUB(CURDATE(), INTERVAL 60 DAY)
      GROUP BY unit_date, status
      ORDER BY unit_date DESC`,
    [student.id],
  );

  const monthStart = new Date();
  monthStart.setDate(1);
  const monthKey = monthStart.toISOString().slice(0, 7);

  const tally = { present: 0, absent: 0, late: 0, leave: 0, unmarked: 0 };
  const byDay = new Map<string, { present: number; absent: number; late: number; leave: number; unmarked: number }>();

  for (const row of rows) {
    const date = dayOf(row.unit_date);
    const status = text(row.status) || "Unmarked";
    const sessions = number(row.sessions);
    const day = byDay.get(date) || { present: 0, absent: 0, late: 0, leave: 0, unmarked: 0 };

    if (status === "Present") { tally.present += sessions; day.present += sessions; }
    else if (status === "Absent") { tally.absent += sessions; day.absent += sessions; }
    else if (status === "Late") { tally.late += sessions; day.late += sessions; }
    else if (status === "Approved Leave" || status === "Half Day" || status === "Field Duty") {
      tally.leave += sessions;
      day.leave += sessions;
    } else { tally.unmarked += sessions; day.unmarked += sessions; }

    byDay.set(date, day);
  }

  const monthRows = rows.filter((row) => dayOf(row.unit_date).startsWith(monthKey));
  const month = { present: 0, absent: 0, late: 0, leave: 0, unmarked: 0 };
  for (const row of monthRows) {
    const status = text(row.status) || "Unmarked";
    const sessions = number(row.sessions);
    if (status === "Present") month.present += sessions;
    else if (status === "Absent") month.absent += sessions;
    else if (status === "Late") month.late += sessions;
    else if (status === "Approved Leave" || status === "Half Day" || status === "Field Duty") month.leave += sessions;
    else month.unmarked += sessions;
  }

  const marked = month.present + month.absent + month.late;
  const pct = marked ? Math.round((month.present / marked) * 100) : 0;

  const days = [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 30)
    .map(([date, day]) => {
      const sessions = day.present + day.absent + day.late + day.leave + day.unmarked;
      let status = "Present";
      if (day.absent > 0) status = "Absent";
      else if (day.late > 0) status = "Late";
      else if (day.leave > 0) status = "Approved Leave";
      else if (day.unmarked > 0) status = "Unmarked";
      return { date, status, sessions };
    });

  return {
    monthLabel: MONTHS[monthStart.getMonth()],
    present: month.present,
    absent: month.absent,
    late: month.late,
    leave: month.leave,
    unmarked: month.unmarked,
    total: month.present + month.absent + month.late + month.leave + month.unmarked,
    pct,
    days,
  };
}

/* ----------------------------------------------------------------- exams */

export type PortalExam = {
  id: number;
  examNo: string;
  name: string;
  subject: string;
  className: string;
  maxMarks: number;
  passMarks: number;
  obtained: number | null;
  entryStatus: string;
  assessmentDate: string;
  pct: number | null;
  passed: boolean | null;
};

/** The marks of one student, newest first. */
export async function portalExams(student: PortalStudent): Promise<PortalExam[]> {
  const rows = await query<Row>(
    `SELECT e.id, e.exam_no, e.name, e.subject_name, e.class_name, e.max_marks, e.pass_marks,
            e.assessment_date, e.status AS exam_status, e.term,
            m.obtained, m.entry_status
       FROM exam_marks m
       JOIN exams e ON e.id = m.exam_id
      WHERE m.student_id = ?
      ORDER BY e.assessment_date DESC, e.id DESC
      LIMIT 60`,
    [student.id],
  );

  return rows.map((row) => {
    const obtained = row.obtained === null || row.obtained === undefined ? null : number(row.obtained);
    const maxMarks = number(row.max_marks);
    const passMarks = number(row.pass_marks);
    return {
      id: Number(row.id),
      examNo: text(row.exam_no),
      name: text(row.name),
      subject: text(row.subject_name),
      className: text(row.class_name),
      maxMarks,
      passMarks,
      obtained,
      entryStatus: text(row.entry_status),
      assessmentDate: dayOf(row.assessment_date),
      pct: obtained === null || !maxMarks ? null : Math.round((obtained / maxMarks) * 100),
      passed: obtained === null ? null : obtained >= passMarks,
    };
  });
}
