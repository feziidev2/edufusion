import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

const discountTypes = ["Fixed", "Percent"];

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Reporting Area > Fee Discount Report (PRD).
 *
 *   "Date/session/head/type/approver > approved concessions, applied
 *    amount aur affected students > fee-plan/credit note detail. Future
 *    discount eligibility aur already applied discount alag figures hon."
 *
 * Contract:
 *  - Already-applied discounts come from fee_invoices (discount > 0)
 *    and are shown as credit notes against invoices.
 *  - Approved concessions come from fee_concessions (status Approved).
 *  - Future eligibility / pending concessions are fee_concessions that
 *    are Draft or Pending Approval - reported separately so already-
 *    applied and future-eligible figures never mix.
 *  - Export is restricted to admin.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const fromDate = text(url.searchParams.get("fromDate"), 10);
  const toDate = text(url.searchParams.get("toDate"), 10);
  const session = text(url.searchParams.get("session"), 40);
  const type = text(url.searchParams.get("type"), 20);
  const approver = text(url.searchParams.get("approver"), 120);
  const campus = text(url.searchParams.get("campus"), 100);
  const exportCsv = url.searchParams.get("export") === "1";
  if (exportCsv && user.role !== "admin") {
    return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
  }
  if ((fromDate && !validDate(fromDate)) || (toDate && !validDate(toDate)) || (fromDate && toDate && fromDate > toDate)) {
    return NextResponse.json({ error: "Enter a valid date range. The end date must be on or after the start date." }, { status: 400 });
  }

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    /* --------------------------- applied discounts (invoices) --------------------------- */
    const invWhere: string[] = ["fi.discount > 0", "fi.status NOT IN ('Draft', 'Voided', 'Cancelled')"];
    const invParams: unknown[] = [];
    if (fromDate) { invWhere.push("DATE(fi.created_at) >= ?"); invParams.push(fromDate); }
    if (toDate) { invWhere.push("DATE(fi.created_at) <= ?"); invParams.push(toDate); }
    if (session) { invWhere.push("fi.session_name = ?"); invParams.push(session); }
    if (campus) { invWhere.push("fi.campus = ?"); invParams.push(campus); }

    const matchConcession = Boolean(type || approver);
    const matchClauses = [...(type ? ["fc.discount_type = ?"] : []), ...(approver ? ["fc.approved_by = ?"] : [])];
    const matchParams = [type, approver].filter(Boolean);
    const appliedRows = (await q(
      `SELECT fi.invoice_no AS invoiceNo, fi.admission_no AS admissionNo, fi.student_name AS studentName,
              fi.class_name AS className, fi.campus, fi.session_name AS sessionName,
              ${matchConcession ? "LEAST(fi.discount, linked.amount)" : "fi.discount"} AS discount, fi.total,
              fi.status, DATE_FORMAT(fi.created_at, '%Y-%m-%d') AS createdAt, linked.approvers
         FROM fee_invoices fi
         ${matchConcession ? "JOIN" : "LEFT JOIN"} (
            SELECT ch.invoice_id, SUM(ch.discount_amount) AS amount,
                   GROUP_CONCAT(DISTINCT fc.approved_by ORDER BY fc.approved_by SEPARATOR ', ') AS approvers
              FROM fee_charges ch JOIN fee_concessions fc ON fc.id = ch.concession_id
             WHERE ch.discount_amount > 0 ${matchClauses.length ? "AND " + matchClauses.join(" AND ") : ""}
             GROUP BY ch.invoice_id
         ) linked ON linked.invoice_id = fi.id
        WHERE ${invWhere.join(" AND ")}
        ORDER BY fi.created_at DESC, fi.id DESC`,
      [...matchParams, ...invParams],
    )) as Record<string, unknown>[];
    const appliedDiscounts = (appliedRows as Record<string, unknown>[]).map((r) => ({
      invoiceNo: String(r.invoiceNo),
      admissionNo: String(r.admissionNo),
      studentName: String(r.studentName),
      className: String(r.className),
      campus: String(r.campus),
      sessionName: String(r.sessionName),
      discount: round2(Number(r.discount) || 0),
      total: round2(Number(r.total) || 0),
      status: String(r.status),
      createdAt: String(r.createdAt || ""),
      approvedBy: String(r.approvers || ""),
    }));

    /* --------------------------- approved concessions --------------------------- */
    const concWhere: string[] = ["fc.status = 'Approved'"];
    const concParams: unknown[] = [];
    if (fromDate) { concWhere.push("DATE(fc.approved_at) >= ?"); concParams.push(fromDate); }
    if (toDate) { concWhere.push("DATE(fc.approved_at) <= ?"); concParams.push(toDate); }
    if (session) { concWhere.push("fc.session_name = ?"); concParams.push(session); }
    if (campus) { concWhere.push("fc.campus = ?"); concParams.push(campus); }
    if (type) { concWhere.push("fc.discount_type = ?"); concParams.push(type); }
    if (approver) { concWhere.push("fc.approved_by = ?"); concParams.push(approver); }

    const concRows = (await q(
      `SELECT fc.id, fc.admission_no AS admissionNo, fc.student_name AS studentName, fc.class_name AS className,
              fc.campus, fc.session_name AS sessionName, fc.discount_type AS discountType, fc.discount_value AS discountValue,
              fc.reason, fc.approved_by AS approvedBy, DATE_FORMAT(fc.approved_at, '%Y-%m-%d') AS approvedAt,
              DATE_FORMAT(fc.effective_from, '%Y-%m-%d') AS effectiveFrom,
              DATE_FORMAT(fc.effective_to, '%Y-%m-%d') AS effectiveTo, fc.status
         FROM fee_concessions fc
        WHERE ${concWhere.join(" AND ")}
        ORDER BY fc.approved_at DESC`,
      concParams,
    )) as Record<string, unknown>[];
    const approvedConcessions = (concRows as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      admissionNo: String(r.admissionNo),
      studentName: String(r.studentName),
      className: String(r.className),
      campus: String(r.campus),
      sessionName: String(r.sessionName),
      discountType: String(r.discountType),
      discountValue: round2(Number(r.discountValue) || 0),
      reason: String(r.reason || ""),
      approvedBy: String(r.approvedBy || ""),
      approvedAt: String(r.approvedAt || ""),
      effectiveFrom: String(r.effectiveFrom || ""),
      effectiveTo: String(r.effectiveTo || ""),
      status: String(r.status),
    }));

    /* --------------------------- pending / future eligibility --------------------------- */
    const pendingDate = "COALESCE(fc.submitted_at, fc.created_at)";
    const pendingWhere = ["fc.status IN ('Draft', 'Pending Approval')"];
    const pendingParams: string[] = [];
    if (fromDate) { pendingWhere.push(`DATE(${pendingDate}) >= ?`); pendingParams.push(fromDate); }
    if (toDate) { pendingWhere.push(`DATE(${pendingDate}) <= ?`); pendingParams.push(toDate); }
    if (session) { pendingWhere.push("fc.session_name = ?"); pendingParams.push(session); }
    if (campus) { pendingWhere.push("fc.campus = ?"); pendingParams.push(campus); }
    if (type) { pendingWhere.push("fc.discount_type = ?"); pendingParams.push(type); }
    const pendingRows = approver ? [] : (await q(
      `SELECT fc.id, fc.admission_no AS admissionNo, fc.student_name AS studentName, fc.class_name AS className,
              fc.campus, fc.session_name AS sessionName, fc.discount_type AS discountType, fc.discount_value AS discountValue,
              fc.status, DATE_FORMAT(fc.effective_from, '%Y-%m-%d') AS effectiveFrom, fc.requested_by AS requestedBy,
              DATE_FORMAT(fc.submitted_at, '%Y-%m-%d') AS submittedAt, DATE_FORMAT(${pendingDate}, '%Y-%m-%d') AS recordedAt
         FROM fee_concessions fc
        WHERE ${pendingWhere.join(" AND ")}
        ORDER BY ${pendingDate} DESC, fc.id DESC`,
      pendingParams,
    )) as Record<string, unknown>[];
    const pendingEligibility = (pendingRows as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      admissionNo: String(r.admissionNo),
      studentName: String(r.studentName),
      className: String(r.className),
      campus: String(r.campus),
      sessionName: String(r.sessionName),
      discountType: String(r.discountType),
      discountValue: round2(Number(r.discountValue) || 0),
      status: String(r.status),
      effectiveFrom: String(r.effectiveFrom || ""),
      requestedBy: String(r.requestedBy || ""),
      submittedAt: String(r.submittedAt || ""),
      recordedAt: String(r.recordedAt || ""),
    }));

    /* --------------------------- export (restricted) --------------------------- */
    if (exportCsv) {
      const header = "Type,Invoice/Concession,Student,Class,Session,Discount Type,Value,Applied Amount,Status,Approver,Date";
      const lines = [header];
      const csvRow = (fields: (string | number)[]) => fields.map((value) => {
        if (typeof value === "number") return value;
        const cell = /^[\s]*[=+\-@]/.test(value) ? "'" + value : value;
        return /[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell;
      }).join(",");
      for (const a of appliedDiscounts) {
        lines.push(csvRow(["Applied", a.invoiceNo, a.studentName, a.className, a.sessionName, "Invoice discount", a.discount.toFixed(2), a.discount.toFixed(2), a.status, a.approvedBy, a.createdAt]));
      }
      for (const c of approvedConcessions) {
        lines.push(csvRow(["Approved Concession", c.id, c.studentName, c.className, c.sessionName, c.discountType, c.discountValue.toFixed(2), "", c.status, c.approvedBy, c.approvedAt]));
      }
      for (const p of pendingEligibility) {
        lines.push(csvRow(["Pending/Eligible", p.id, p.studentName, p.className, p.sessionName, p.discountType, p.discountValue.toFixed(2), "", p.status, p.requestedBy, p.recordedAt]));
      }
      const csv = lines.join("\n") + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="fee-discount-report.csv"`,
        },
      });
    }

    const [sessions, campuses, approvers] = await Promise.all([
      q("SELECT session_name AS name FROM fee_invoices UNION SELECT session_name FROM fee_concessions ORDER BY name"),
      q("SELECT campus AS name FROM fee_invoices UNION SELECT campus FROM fee_concessions ORDER BY name"),
      q("SELECT DISTINCT approved_by AS name FROM fee_concessions ORDER BY name"),
    ]);
    const optionNames = (rows: unknown) => (rows as { name: string | null }[]).flatMap(({ name }) => name?.trim() ? [name] : []);

    const totals = {
      appliedCount: appliedDiscounts.length,
      appliedAmount: round2(appliedDiscounts.reduce((a, r) => a + r.discount, 0)),
      approvedCount: approvedConcessions.length,
      approvedValue: round2(approvedConcessions.reduce((a, r) => a + r.discountValue, 0)),
      pendingCount: pendingEligibility.length,
      pendingValue: round2(pendingEligibility.reduce((a, r) => a + r.discountValue, 0)),
      affectedStudents: new Set([...appliedDiscounts.map((r) => r.admissionNo), ...approvedConcessions.map((r) => r.admissionNo), ...pendingEligibility.map((r) => r.admissionNo)]).size,
    };

    return NextResponse.json({
      dateBasis: "The date range uses invoice creation, concession approval, and request submission dates. Unsubmitted drafts use their creation date. Type and approver filters match recorded concessions on invoices. Requests awaiting approval have no approver.",
      filters: { fromDate, toDate, session, type, approver, campus },
      options: {
        sessions: optionNames(sessions),
        campuses: optionNames(campuses),
        approvers: optionNames(approvers),
        types: discountTypes,
      },
      appliedDiscounts,
      approvedConcessions,
      pendingEligibility,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("fee discount report failed", err);
    return NextResponse.json({ error: "The fee discount report could not be generated." }, { status: 500 });
  }
}
