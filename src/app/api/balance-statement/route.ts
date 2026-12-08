import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { statementCampuses } from "@/lib/balance-statement-access";
import type { SessionUser } from "@/lib/session";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { isoDate } from "@/lib/admission-inquiries";

/**
 * Print Balance Sheet (PRD: accounting > print balance sheet).
 *
 *   "Menu ka naam preserve rahe. Is Accounting screen ko Student/Family
 *    Balance Statement mode dein: entity, cutoff/date range > opening
 *    balance, charges, adjustments, payments, advances aur closing balance
 *    > preview/print with statement number. Isay school ki statutory balance
 *    sheet label na karein. School-level Assets/Liabilities/Equity statement
 *    tabhi available ho jab complete general ledger configured ho."
 *
 * How the statement stays honest:
 *
 *   - Every figure is event-dated and walks the fee ledger, never the
 *     invoice's mutable paid_amount: charges are invoices at their issue
 *     date, payments at their posted/received date, adjustments at their
 *     applied date. Advance-applied money arrives as Posted payments with
 *     method 'Advance' (the allocation makes no separate payment row), so it
 *     is counted exactly once - shown as its own statement line.
 *   - The opening balance runs the SAME walk with everything dated before
 *     the period; closing = opening + charges − payments − credited
 *     adjustments. A drift check compares that closing against the current
 *     Σ(total − paid_amount) and warns when the two disagree.
 *   - The statement number is only assigned when a statement is PRINTED:
 *     the preview shows the next number in sequence but writes nothing, and
 *     the print stamps the row into balance_statements with the figures as
 *     issued.
 *   - No statutory Assets/Liabilities/Equity numbers are ever produced here:
 *     the school-level statement is gated behind a complete general ledger
 *     (chart of accounts + journals + period close), which is not configured.
 */

const STATEMENT_PREFIX = "STMT";
const ADJUSTMENT_CREDIT = new Set(["Credit Adjustment", "Refund"]);

type MovementRow = {
  date: string;
  doc: string;
  description: string;
  kind: string;
  charge: number;
  credit: number;
};

type AdvanceHeldRow = {
  advanceNo: string;
  receivedAt: string;
  amount: number;
  allocated: number;
  held: number;
};

type Statement = {
  entity: { type: string; ref: string; name: string; campus: string; guardian: string; children: { name: string; className: string; status: string }[] };
  from: string;
  to: string;
  opening: number;
  closing: number;
  totals: { charges: number; payments: number; advancesApplied: number; adjustments: number };
  rows: MovementRow[];
  advancesHeld: AdvanceHeldRow[];
  warnings: string[];
  statementNo: string;
  provider: string;
};

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function statementScope(request: Request, user: SessionUser) {
  const allowed = await statementCampuses(user);
  const requested = text(new URL(request.url).searchParams.get("campus") ?? campusFromCookie(request), 100);
  if (allowed && (!allowed.length || (requested && !allowed.includes(requested)))) return null;
  const values = requested ? [requested] : allowed ?? [];
  return { sql: values.length ? `s.campus IN (${values.map(() => "?").join(",")})` : "", values };
}

type StatementScope = NonNullable<Awaited<ReturnType<typeof statementScope>>>;

/** The entity: one student, or every child in scope that shares a family code. */
async function resolveEntity(
  scope: StatementScope,
  kind: string,
  ref: string,
): Promise<{
  students: {
    admissionNo: string;
    fullName: string;
    className: string;
    campus: string;
    familyCode: string;
    guardian: string;
    guardianMobile: string;
    status: string;
  }[];
} | null | { error: string }> {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (kind === "Student") {
    conditions.push("s.admission_no = ?");
    values.push(ref);
  } else if (kind === "Family") {
    conditions.push("COALESCE(s.family_code, '') = ?");
    values.push(ref);
    conditions.push("COALESCE(s.family_code, '') <> ''");
  } else {
    return { error: "Choose whether the statement is for a student or a family." };
  }
  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }

  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS fullName,
            s.campus, COALESCE(s.family_code, '') AS familyCode,
            COALESCE(s.guardian_name, '') AS guardian,
            COALESCE(s.guardian_mobile, '') AS guardianMobile, s.status
       FROM students s
      WHERE ${conditions.join(" AND ")}
      ORDER BY s.full_name`,
    values,
  );
  const students = rows as {
    admissionNo: string;
    fullName: string;
    className: string;
    campus: string;
    familyCode: string;
    guardian: string;
    guardianMobile: string;
    status: string;
  }[];
  if (!students.length) return null;

  /* the class lives on the active enrollment, not on the student row */
  const [enrollmentRows] = await db.query(
    `SELECT admission_no AS admissionNo, class_name AS className
       FROM student_enrollments
      WHERE admission_no IN (${students.map(() => "?").join(",")}) AND status = 'Active'
      ORDER BY id`,
    students.map((student) => student.admissionNo),
  ).catch(() => [[]]);
  const classNameByAdmission = new Map<string, string>();
  for (const row of enrollmentRows as { admissionNo: string; className: string }[]) {
    if (row.className && !classNameByAdmission.has(row.admissionNo)) classNameByAdmission.set(row.admissionNo, row.className);
  }
  for (const student of students) student.className = classNameByAdmission.get(student.admissionNo) || "";
  if (!students.length) return null;
  return { students };
}

/** Next statement number in sequence - shown on previews, stamped on print. */
async function nextStatementNo() {
  const [rows] = await db.query(
    `SELECT statement_no AS no FROM balance_statements WHERE statement_no LIKE ? ORDER BY statement_no DESC LIMIT 1`,
    [`${STATEMENT_PREFIX}-${new Date().getFullYear()}-%`],
  );
  const current = String((rows as { no: string }[])[0]?.no ?? "").match(/(\d+)$/)?.[1];
  return `${STATEMENT_PREFIX}-${new Date().getFullYear()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

/**
 * The full statement walk. Charges, payments and adjustments are all placed
 * by their own event dates; before `from` they build the opening balance,
 * between `from` and `to` they are the period's movement rows.
 */
async function buildStatement(scope: StatementScope, kind: string, ref: string, from: string | null, to: string): Promise<Statement | { error: string }> {
  const entity = await resolveEntity(scope, kind, ref);
  if (entity && "error" in entity) return { error: entity.error };
  if (!entity) {
    return {
      error: kind === "Student" ? "No student matches that admission number." : "No family matches that family code.",
    };
  }
  const entityStudents = entity.students;

  const admissionNos = entityStudents.map((student) => student.admissionNo);
  const inClause = admissionNos.map(() => "?").join(",");
  const entityName =
    kind === "Student"
      ? entityStudents[0].fullName
      : entityStudents.map((student) => student.fullName).sort().join(", ");
  const guardian = Array.from(new Set(entityStudents.map((student) => student.guardian).filter(Boolean))).join("; ");

  /* -------- charges: invoices at their issue date -------- */
  const [invoiceRows] = await db.query(
    `SELECT i.invoice_no AS doc, i.student_name AS studentName, i.class_name AS className,
            DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS date, i.subtotal, i.discount, i.tax_amount, i.total, i.status
       FROM fee_invoices i
      WHERE i.admission_no IN (${inClause})
        AND i.status NOT IN ('Draft', 'Voided')
        AND i.issue_date <= ?
      ORDER BY i.issue_date, i.invoice_no`,
    [...admissionNos, to],
  );

  /* -------- payments (cash + advance-applied) at their posted date -------- */
  const [paymentRows] = await db.query(
    `SELECT p.reference AS doc, p.method, p.amount,
            DATE_FORMAT(COALESCE(p.posted_at, p.received_at), '%Y-%m-%d') AS date,
            i.invoice_no AS invoiceDoc
       FROM fee_payments p
       JOIN fee_invoices i ON i.id = p.invoice_id
      WHERE i.admission_no IN (${inClause})
        AND p.status = 'Posted'
        AND DATE(COALESCE(p.posted_at, p.received_at)) <= ?
      ORDER BY COALESCE(p.posted_at, p.received_at), p.id`,
    [...admissionNos, to],
  );

  /* -------- applied adjustments at their applied date -------- */
  const [adjustmentRows] = await db.query(
    `SELECT a.adjustment_no AS doc, a.type, a.amount, a.reason,
            DATE_FORMAT(a.applied_at, '%Y-%m-%d') AS date, i.invoice_no AS invoiceDoc
       FROM fee_adjustments a
       JOIN fee_invoices i ON i.id = a.invoice_id
      WHERE i.admission_no IN (${inClause})
        AND a.status = 'Applied'
        AND a.applied_at IS NOT NULL
        AND DATE(a.applied_at) <= ?`,
    [...admissionNos, to],
  ).catch(() => [[]]);

  /* -------- advances held (informational - not part of receivable) -------- */
  const [advanceRows] = await db.query(
    `SELECT a.advance_no, a.amount, a.status,
            DATE_FORMAT(a.received_at, '%Y-%m-%d') AS receivedAt,
            COALESCE((SELECT SUM(x.amount) FROM fee_advance_allocations x WHERE x.advance_id = a.id), 0) AS allocated
       FROM fee_advances a
      WHERE a.admission_no IN (${inClause})
        AND a.status = 'Active'
      ORDER BY a.received_at`,
    admissionNos,
  ).catch(() => [[]]);

  const hasFrom = Boolean(from);
  const fromBound = from ?? "";
  const beforeBoundary = (date: string) => hasFrom && date < fromBound;

  let opening = 0;
  let chargesTotal = 0;
  let paymentsTotal = 0;
  let advancesAppliedTotal = 0;
  let adjustmentsTotal = 0;
  const rows: MovementRow[] = [];

  for (const invoice of invoiceRows as Record<string, unknown>[]) {
    const amount = round2(Number(invoice.total));
    if (beforeBoundary(String(invoice.date))) {
      opening = round2(opening + amount);
    } else {
      chargesTotal = round2(chargesTotal + amount);
      rows.push({
        date: String(invoice.date),
        doc: String(invoice.doc),
        description: `Invoice · ${invoice.studentName} · ${invoice.className || "—"}${invoice.status === "Partially Paid" ? " (partially paid)" : invoice.status === "Paid" ? " (paid)" : ""}`,
        kind: "Charge",
        charge: amount,
        credit: 0,
      });
    }
  }

  for (const payment of paymentRows as Record<string, unknown>[]) {
    const amount = round2(Number(payment.amount));
    const isAdvance = payment.method === "Advance";
    if (beforeBoundary(String(payment.date))) {
      opening = round2(opening - amount);
    } else {
      if (isAdvance) advancesAppliedTotal = round2(advancesAppliedTotal + amount);
      else paymentsTotal = round2(paymentsTotal + amount);
      rows.push({
        date: String(payment.date),
        doc: String(payment.doc || payment.invoiceDoc || "—"),
        description: isAdvance
          ? `Advance applied · against ${payment.invoiceDoc}`
          : `Payment received · ${payment.method} · against ${payment.invoiceDoc}`,
        kind: isAdvance ? "Advance applied" : "Payment received",
        charge: 0,
        credit: amount,
      });
    }
  }

  for (const adjustment of adjustmentRows as Record<string, unknown>[]) {
    const amount = round2(Number(adjustment.amount));
    const creditSide = ADJUSTMENT_CREDIT.has(String(adjustment.type));
    if (beforeBoundary(String(adjustment.date))) {
      opening = round2(opening + (creditSide ? -amount : amount));
    } else {
      adjustmentsTotal = round2(adjustmentsTotal + (creditSide ? -amount : amount));
      rows.push({
        date: String(adjustment.date),
        doc: String(adjustment.doc),
        description: `Adjustment · ${adjustment.type}${adjustment.reason ? ` · ${adjustment.reason}` : ""} · against ${adjustment.invoiceDoc}`,
        kind: "Adjustment",
        charge: creditSide ? 0 : amount,
        credit: creditSide ? amount : 0,
      });
    }
  }

  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  /* closing is the algebra of the walk itself */
  let closing = opening;
  for (const row of rows) closing = round2(closing + row.charge - row.credit);

  /* drift check: the walk against the invoices' current paid-to-date */
  const [balanceRows] = await db.query(
    `SELECT SUM(i.total - i.paid_amount) AS receivable
       FROM fee_invoices i
      WHERE i.admission_no IN (${inClause}) AND i.status NOT IN ('Draft', 'Voided') AND i.issue_date <= ?`,
    [...admissionNos, to],
  );
  const receivable = round2(Number((balanceRows as { receivable: number }[])[0]?.receivable) || 0);
  const drift = round2(closing - receivable);
  const warnings: string[] = [];
  if (Math.abs(drift) > 0.01) {
    warnings.push(
      `The walked closing balance differs from the invoices' current paid-to-date figures by ${drift.toFixed(2)} - the statement follows the payments ledger, so a payment posted outside its invoice's records would show here.`,
    );
  }

  const advancesHeld: AdvanceHeldRow[] = (advanceRows as Record<string, unknown>[])
    .map((row) => ({
      advanceNo: String(row.advance_no),
      receivedAt: String(row.receivedAt),
      amount: round2(Number(row.amount)),
      allocated: round2(Number(row.allocated)),
      held: round2(Number(row.amount) - Number(row.allocated)),
    }))
    .filter((row) => row.held > 0.005);

  return {
    entity: {
      type: kind,
      ref,
      name: entityName,
      campus: new Set(entityStudents.map((student) => student.campus)).size === 1 ? entityStudents[0].campus || "" : "",
      guardian,
      children: entityStudents.map((student) => ({ name: student.fullName, className: student.className, status: student.status })),
    },
    from: from ?? "",
    to,
    opening,
    closing,
    totals: { charges: chargesTotal, payments: paymentsTotal, advancesApplied: advancesAppliedTotal, adjustments: adjustmentsTotal },
    rows,
    advancesHeld,
    warnings,
    statementNo: await nextStatementNo(),
    provider: "",
  };
}

function parseStatementQuery(request: Request) {
  const query = rawQuery(request);
  return {
    kind: text(pickQuery(query, "kind"), 10) === "Student" ? "Student" : "Family",
    ref: text(pickQuery(query, "entity"), 32),
    from: isoDate(pickQuery(query, "from")),
    to: isoDate(pickQuery(query, "to")) || todayIso(),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = await statementScope(request, user);
  if (!scope) return NextResponse.json({ error: "You need a campus assignment to build statements for this campus." }, { status: 403 });
  const query = rawQuery(request);

  /* -------- the entity finder for the picker -------- */
  if (pickQuery(query, "view") === "find") {
    const find = text(pickQuery(query, "find"), 60);
    if (!find) return NextResponse.json({ students: [] });
    const like = `%${find}%`;
    const conditions = [
      "(s.admission_no LIKE ? OR s.full_name LIKE ? OR COALESCE(s.family_code, '') LIKE ?)",
      "s.status NOT IN ('Alumni')",
    ];
    const values: (string | number)[] = [like, like, like];
    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }
    const [rows] = await db.query(
      `SELECT s.admission_no AS admissionNo, s.full_name AS fullName,
              s.campus, COALESCE(s.family_code, '') AS familyCode,
              COALESCE(s.guardian_name, '') AS guardian
         FROM students s
        WHERE ${conditions.join(" AND ")}
        ORDER BY s.full_name
        LIMIT 12`,
      values,
    );
    const students = rows as {
      admissionNo: string;
      fullName: string;
      className: string;
      campus: string;
      familyCode: string;
      guardian: string;
    }[];
    if (!students.length) return NextResponse.json({ students: [] });
    const [enrollmentRows] = await db.query(
      `SELECT admission_no AS admissionNo, class_name AS className
         FROM student_enrollments
        WHERE admission_no IN (${students.map(() => "?").join(",")}) AND status = 'Active'
        ORDER BY id`,
      students.map((student) => student.admissionNo),
    ).catch(() => [[]]);
    const classNameByAdmission = new Map<string, string>();
    for (const row of enrollmentRows as { admissionNo: string; className: string }[]) {
      if (row.className && !classNameByAdmission.has(row.admissionNo)) classNameByAdmission.set(row.admissionNo, row.className);
    }
    for (const student of students) student.className = classNameByAdmission.get(student.admissionNo) || "";
    return NextResponse.json({ students });
  }

  /* -------- the statement preview (nothing is written) -------- */
  const parsed = parseStatementQuery(request);
  if (!parsed.ref) return NextResponse.json({ error: "Choose a student or a family to build the statement for." }, { status: 400 });
  const statement = await buildStatement(scope, parsed.kind, parsed.ref, parsed.from, parsed.to);
  if ("error" in statement) return NextResponse.json({ error: statement.error }, { status: 404 });
  if (user.role !== "admin" && !statement.entity.campus) {
    return NextResponse.json({ error: "Choose one campus to build this family’s statement." }, { status: 400 });
  }
  return NextResponse.json(statement);
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const scope = await statementScope(request, user);
    if (!scope) return NextResponse.json({ error: "You need a campus assignment to build statements for this campus." }, { status: 403 });
    const body = (await request.json()) as Record<string, unknown>;
    if (body.kind !== "print") return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });

    /* the print re-walks the ledger so the figures printed are fresh */
    const statement = await buildStatement(
      scope,
      text(body.entityType, 10) === "Student" ? "Student" : "Family",
      text(body.entityRef, 32),
      isoDate(body.from),
      isoDate(body.to) || todayIso(),
    );
    if ("error" in statement) return NextResponse.json({ error: statement.error }, { status: 404 });
    if (user.role !== "admin" && !statement.entity.campus) {
      return NextResponse.json({ error: "Choose one campus to issue this family’s statement." }, { status: 400 });
    }

    const snapshot = JSON.stringify({
      guardian: statement.entity.guardian,
      rows: statement.rows,
      advancesHeld: statement.advancesHeld,
      warnings: statement.warnings,
    });
    let statementNo = statement.statementNo;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await db.query(
          `INSERT INTO balance_statements
         (statement_no, entity_type, entity_ref, entity_name, campus, from_date, to_date,
          opening, charges, adjustments, payments, advances_applied, closing, printed_by, printed_at, snapshot_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
          [
            statementNo, statement.entity.type, statement.entity.ref, statement.entity.name || null,
            statement.entity.campus || null, statement.from || null, statement.to, statement.opening,
            statement.totals.charges, statement.totals.adjustments, statement.totals.payments,
            statement.totals.advancesApplied, statement.closing, actor, snapshot,
          ],
        );
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "ER_DUP_ENTRY" || attempt >= 3) throw error;
        statementNo = await nextStatementNo();
      }
    }

    return NextResponse.json({
      ...statement,
      statementNo,
      message: `Statement ${statementNo} issued for ${statement.entity.ref}.`,
    });
  } catch (error) {
    console.error("Balance statement failed:", error);
    return NextResponse.json({ error: "The statement could not be printed." }, { status: 500 });
  }
}
