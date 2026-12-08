import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Reporting Area > List of Unpaid Invoices (PRD).
 *
 *   "Cutoff/class/status > issued invoices with zero or partial
 *    payment, billed/paid/remaining aur due date > invoice detail/
 *    export. Overdue aur not-yet-due separate columns."
 *
 * Contract:
 *  - Only invoices with status Issued / Partially Paid / Overdue and
 *    a remaining balance > 0. Voided/Draft/Paid excluded.
 *  - billed = total, paid = paid_amount, remaining = total - paid.
 *  - Overdue (due before cutoff) and due on the cutoff
 *    are reported in separate columns/totals.
 *  - Detail returns the invoice's line items and payments.
 *  - Export is restricted to admin.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const cutoffDate = text(url.searchParams.get("cutoffDate"), 10) || new Date().toISOString().slice(0, 10);
  const campus = text(url.searchParams.get("campus"), 100);
  const className = text(url.searchParams.get("className"), 60);
  const session = text(url.searchParams.get("session"), 40);
  const status = text(url.searchParams.get("status"), 20);
  const detailId = Number(url.searchParams.get("detail"));
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    /* --------------------------- detail --------------------------- */
    if (detailId) {
      const invRows = (await q("SELECT *, DATE_FORMAT(issue_date, '%Y-%m-%d') AS issue_day, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_day FROM fee_invoices WHERE id = ?", [detailId])) as Record<string, unknown>[];
      const inv = invRows[0];
      if (!inv) return NextResponse.json({ error: "That invoice no longer exists." }, { status: 404 });
      const items = (await q("SELECT fee_type, description, amount, refundable FROM fee_invoice_items WHERE invoice_id = ?", [detailId])) as Record<string, unknown>[];
      const payments = (await q("SELECT id, amount, method, reference, status, DATE_FORMAT(received_at, '%Y-%m-%d') AS received_day FROM fee_payments WHERE invoice_id = ? ORDER BY received_at", [detailId])) as Record<string, unknown>[];
      return NextResponse.json({
        invoice: {
          id: Number(inv.id),
          invoiceNo: String(inv.invoice_no),
          admissionNo: String(inv.admission_no),
          studentName: String(inv.student_name),
          className: String(inv.class_name),
          campus: String(inv.campus),
          sessionName: String(inv.session_name),
          issueDate: String(inv.issue_day),
          dueDate: String(inv.due_day),
          subtotal: round2(Number(inv.subtotal) || 0),
          discount: round2(Number(inv.discount) || 0),
          tax: round2(Number(inv.tax_amount) || 0),
          total: round2(Number(inv.total) || 0),
          paidAmount: round2(Number(inv.paid_amount) || 0),
          remaining: round2(Number(inv.total) - Number(inv.paid_amount)),
          status: String(inv.status),
          notes: String(inv.notes || ""),
        },
        items: (items as Record<string, unknown>[]).map((i) => ({
          feeType: String(i.fee_type),
          description: String(i.description || ""),
          amount: round2(Number(i.amount) || 0),
          refundable: Number(i.refundable) === 1,
        })),
        payments: (payments as Record<string, unknown>[]).map((p) => ({
          id: Number(p.id),
          amount: round2(Number(p.amount) || 0),
          method: String(p.method),
          reference: String(p.reference || ""),
          status: String(p.status),
          receivedAt: String(p.received_day || ""),
        })),
      });
    }

    if (exportCsv && user.role !== "admin") {
      return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
    }

    /* --------------------------- main report --------------------------- */
    const where: string[] = ["fi.status IN ('Issued','Partially Paid','Overdue')", "(fi.total - fi.paid_amount) > 0"];
    const params: unknown[] = [];
    if (cutoffDate) { where.push("fi.due_date <= ?"); params.push(cutoffDate); }
    if (campus) { where.push("fi.campus = ?"); params.push(campus); }
    if (className) { where.push("fi.class_name = ?"); params.push(className); }
    if (session) { where.push("fi.session_name = ?"); params.push(session); }
    if (status) { where.push("fi.status = ?"); params.push(status); }

    const rows = (await q(
      `SELECT fi.id, fi.invoice_no AS invoiceNo, fi.admission_no AS admissionNo, fi.student_name AS studentName,
              fi.class_name AS className, fi.campus, fi.session_name AS sessionName,
              DATE_FORMAT(fi.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS dueDate,
              fi.total, fi.paid_amount AS paidAmount, fi.status
         FROM fee_invoices fi
        WHERE ${where.join(" AND ")}
        ORDER BY fi.due_date, fi.student_name, fi.id`,
      params,
    )) as Record<string, unknown>[];

    const reportRows = (rows as Record<string, unknown>[]).map((r) => {
      const total = round2(Number(r.total) || 0);
      const paid = round2(Number(r.paidAmount) || 0);
      const remaining = round2(total - paid);
      const dueDate = String(r.dueDate);
      const overdue = dueDate < cutoffDate;
      const daysOverdue = overdue ? Math.max(0, Math.floor((new Date(cutoffDate).getTime() - new Date(dueDate).getTime()) / 86400000)) : 0;
      return {
        id: Number(r.id),
        invoiceNo: String(r.invoiceNo),
        admissionNo: String(r.admissionNo),
        studentName: String(r.studentName),
        className: String(r.className),
        campus: String(r.campus),
        sessionName: String(r.sessionName),
        issueDate: String(r.issueDate),
        dueDate,
        total,
        paidAmount: paid,
        remaining,
        status: String(r.status),
        overdue,
        daysOverdue,
      };
    });

    if (exportCsv) {
      const header = "Invoice,Admission,Student,Class,Campus,Session,Issue Date,Due Date,Total,Paid,Remaining,Status,Overdue";
      const body = reportRows.map((row) => [
        row.invoiceNo, row.admissionNo, row.studentName, row.className, row.campus, row.sessionName,
        row.issueDate, row.dueDate, row.total.toFixed(2), row.paidAmount.toFixed(2), row.remaining.toFixed(2),
        row.status, row.overdue ? "Yes" : "No",
      ].map((value) => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(",")).join("\n");
      return new NextResponse(header + "\n" + body + "\n", {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="unpaid-invoices-report.csv"',
        },
      });
    }

    const totals = {
      invoices: reportRows.length,
      billed: round2(reportRows.reduce((a, r) => a + r.total, 0)),
      paid: round2(reportRows.reduce((a, r) => a + r.paidAmount, 0)),
      remaining: round2(reportRows.reduce((a, r) => a + r.remaining, 0)),
      overdue: reportRows.filter((r) => r.overdue).length,
      notYetDue: reportRows.filter((r) => !r.overdue).length,
      overdueAmount: round2(reportRows.filter((r) => r.overdue).reduce((a, r) => a + r.remaining, 0)),
      notYetDueAmount: round2(reportRows.filter((r) => !r.overdue).reduce((a, r) => a + r.remaining, 0)),
    };

    /* options */
    const campuses = (await q("SELECT DISTINCT campus FROM fee_invoices ORDER BY campus")) as Record<string, unknown>[];
    const sessions = (await q("SELECT DISTINCT session_name FROM fee_invoices ORDER BY session_name")) as Record<string, unknown>[];
    const classNames = (await q(
      "SELECT name AS className FROM classes WHERE TRIM(name) <> '' UNION SELECT class_name FROM fee_invoices WHERE TRIM(class_name) <> ''",
    )) as { className: string }[];

    return NextResponse.json({
      dateBasis: "Includes unpaid invoices due on or before the cutoff. Invoices due before that date are overdue. The balance is the amount billed minus payments recorded at the time you run the report.",
      cutoffDate,
      filters: { campus, className, session, status },
      options: {
        campuses: (campuses as { campus: string }[]).map((c) => c.campus),
        sessions: (sessions as { session_name: string }[]).map((s) => s.session_name),
        classNames: classNames.map((c) => c.className).sort((a, b) => a.localeCompare(b, "en-PK", { numeric: true })),
        statuses: ["Issued", "Partially Paid", "Overdue"],
      },
      rows: reportRows,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("unpaid invoices report failed", err);
    return NextResponse.json({ error: "The unpaid invoices report could not be generated." }, { status: 500 });
  }
}
