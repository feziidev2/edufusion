import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Reporting Area > Fee Defaulters Report (PRD).
 *
 *   "Cutoff, class, minimum balance aur aging select > overdue unpaid
 *    invoice/installment balances with guardian contact > family
 *    grouping/print/export. Future installments aur unverified
 *    payments separately mark hon."
 *
 * Contract:
 *  - Only invoices that are Issued/Partially Paid/Overdue with a due
 *    date on or before the cutoff count. Balance = total - paid_amount.
 *  - Rows below the minimum balance are filtered out.
 *  - Aging buckets: 0-30, 31-60, 61-90, 90+ days overdue.
 *  - Future installments (due after cutoff) and unverified payments
 *    (Pending Verification) are reported SEPARATELY, never mixed into
 *    the overdue totals.
 *  - Family grouping aggregates balances per family_code.
 *  - Export is restricted to admin.
 */

function agingBucket(days: number) {
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

function daysPastDue(cutoffDate: string, dueDate: string) {
  return Math.max(0, Math.floor((Date.parse(cutoffDate) - Date.parse(dueDate)) / 86_400_000));
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const cutoffDate = text(url.searchParams.get("cutoffDate"), 10) || new Date().toISOString().slice(0, 10);
  const campus = text(url.searchParams.get("campus"), 100);
  const className = text(url.searchParams.get("className"), 60);
  const session = text(url.searchParams.get("session"), 40);
  const minBalance = round2(Number(url.searchParams.get("minBalance")) || 0);
  const aging = text(url.searchParams.get("aging"), 10);
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    /* --------------------------- export (restricted) --------------------------- */
    if (exportCsv) {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
      }
      const where: string[] = ["fi.status IN ('Issued','Partially Paid','Overdue')", "fi.due_date <= ?"];
      const params: unknown[] = [cutoffDate];
      if (campus) { where.push("fi.campus = ?"); params.push(campus); }
      if (className) { where.push("fi.class_name = ?"); params.push(className); }
      if (session) { where.push("fi.session_name = ?"); params.push(session); }
      const rows = (await q(
        `SELECT fi.invoice_no, fi.admission_no, fi.student_name, fi.class_name, fi.campus, fi.session_name,
                DATE_FORMAT(fi.issue_date, '%Y-%m-%d') AS issue_date,
                DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS due_date, fi.total, fi.paid_amount,
                s.guardian_name, s.guardian_mobile, s.family_code
           FROM fee_invoices fi
           LEFT JOIN students s ON s.admission_no = fi.admission_no
          WHERE ${where.join(" AND ")}
          ORDER BY fi.due_date, fi.student_name`,
        params,
      )) as Record<string, unknown>[];
      const header = "Invoice,Admission,Student,Class,Campus,Session,Issue Date,Due Date,Total,Paid,Balance,Guardian,Mobile,Family";
      const body = (rows as Record<string, unknown>[])
        .map((r) => {
          const bal = round2(Number(r.total) - Number(r.paid_amount));
          if (bal <= 0 || bal < minBalance) return null;
          const days = daysPastDue(cutoffDate, String(r.due_date));
          if (aging && agingBucket(days) !== aging) return null;
          return `${r.invoice_no},${r.admission_no},"${r.student_name}",${r.class_name},"${r.campus}",${r.session_name},${r.issue_date},${r.due_date},${Number(r.total).toFixed(2)},${Number(r.paid_amount).toFixed(2)},${bal.toFixed(2)},"${r.guardian_name || ""}","${r.guardian_mobile || ""}","${r.family_code || ""}"`;
        })
        .filter(Boolean)
        .join("\n");
      const csv = header + "\n" + body + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="fee-defaulters-report.csv"`,
        },
      });
    }

    /* --------------------------- main report --------------------------- */
    const where: string[] = ["fi.status IN ('Issued','Partially Paid','Overdue')", "fi.due_date <= ?"];
    const params: unknown[] = [cutoffDate];
    if (campus) { where.push("fi.campus = ?"); params.push(campus); }
    if (className) { where.push("fi.class_name = ?"); params.push(className); }
    if (session) { where.push("fi.session_name = ?"); params.push(session); }

    const rows = (await q(
      `SELECT fi.id, fi.invoice_no AS invoiceNo, fi.admission_no AS admissionNo, fi.student_name AS studentName,
              fi.class_name AS className, fi.campus, fi.session_name AS sessionName,
              DATE_FORMAT(fi.issue_date, '%Y-%m-%d') AS issueDate,
              DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS dueDate, fi.total, fi.paid_amount AS paidAmount, fi.status,
              s.gender, s.guardian_name AS guardianName, s.guardian_mobile AS guardianMobile, s.family_code AS familyCode
         FROM fee_invoices fi
         LEFT JOIN students s ON s.admission_no = fi.admission_no
        WHERE ${where.join(" AND ")}
        ORDER BY fi.due_date, fi.student_name`,
      params,
    )) as Record<string, unknown>[];

    const reportRows = (rows as Record<string, unknown>[])
      .map((r) => {
        const balance = round2(Number(r.total) - Number(r.paidAmount));
        const dueDate = String(r.dueDate);
        const daysOverdue = daysPastDue(cutoffDate, dueDate);
        const bucket = agingBucket(daysOverdue);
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
          total: round2(Number(r.total) || 0),
          paidAmount: round2(Number(r.paidAmount) || 0),
          balance,
          status: String(r.status),
          gender: String(r.gender || ""),
          guardianName: String(r.guardianName || ""),
          guardianMobile: String(r.guardianMobile || ""),
          familyCode: String(r.familyCode || ""),
          daysOverdue,
          agingBucket: bucket,
        };
      })
      .filter((r) => r.balance > 0 && r.balance >= minBalance)
      .filter((r) => (aging ? r.agingBucket === aging : true));

    /* --------------------------- future installments --------------------------- */
    const futureRows = (await q(
      `SELECT fi.invoice_no AS invoiceNo, fi.admission_no AS admissionNo, fi.student_name AS studentName,
              fi.class_name AS className, fi.campus, DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS dueDate,
              fi.total, fi.paid_amount AS paidAmount
         FROM fee_invoices fi
        WHERE fi.status IN ('Issued','Partially Paid','Overdue') AND fi.due_date > ?
          ${campus ? "AND fi.campus = ?" : ""}
          ${className ? "AND fi.class_name = ?" : ""}
          ${session ? "AND fi.session_name = ?" : ""}
        ORDER BY fi.due_date`,
      [cutoffDate, ...(campus ? [campus] : []), ...(className ? [className] : []), ...(session ? [session] : [])],
    )) as Record<string, unknown>[];
    const futureInstallments = (futureRows as Record<string, unknown>[]).map((r) => ({
      invoiceNo: String(r.invoiceNo),
      admissionNo: String(r.admissionNo),
      studentName: String(r.studentName),
      className: String(r.className),
      campus: String(r.campus),
      dueDate: String(r.dueDate),
      total: round2(Number(r.total) || 0),
      paidAmount: round2(Number(r.paidAmount) || 0),
      balance: round2(Number(r.total) - Number(r.paidAmount)),
    }));

    /* --------------------------- unverified payments --------------------------- */
    const unverifiedRows = (await q(
      `SELECT fp.id, fp.invoice_id AS invoiceId, fi.invoice_no AS invoiceNo, fi.student_name AS studentName,
              fi.class_name AS className, fi.campus, fp.amount, fp.method, fp.reference, fp.status,
              DATE_FORMAT(fp.received_at, '%Y-%m-%d') AS receivedAt
         FROM fee_payments fp
         LEFT JOIN fee_invoices fi ON fi.id = fp.invoice_id
        WHERE fp.status = 'Pending Verification'
        ORDER BY fp.received_at DESC
        LIMIT 200`,
    )) as Record<string, unknown>[];
    const unverifiedPayments = (unverifiedRows as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      invoiceId: r.invoiceId === null ? null : Number(r.invoiceId),
      invoiceNo: String(r.invoiceNo || ""),
      studentName: String(r.studentName || ""),
      className: String(r.className || ""),
      campus: String(r.campus || ""),
      amount: round2(Number(r.amount) || 0),
      method: String(r.method),
      reference: String(r.reference || ""),
      status: String(r.status),
      receivedAt: String(r.receivedAt || ""),
    }));

    /* --------------------------- family grouping --------------------------- */
    const familyMap: Record<string, { familyCode: string; students: string[]; balance: number; count: number }> = {};
    for (const r of reportRows) {
      const key = r.familyCode || r.admissionNo;
      if (!familyMap[key]) familyMap[key] = { familyCode: key, students: [], balance: 0, count: 0 };
      familyMap[key].students.push(r.studentName);
      familyMap[key].balance = round2(familyMap[key].balance + r.balance);
      familyMap[key].count += 1;
    }
    const familyGroups = Object.values(familyMap).sort((a, b) => b.balance - a.balance);

    /* --------------------------- options --------------------------- */
    const campuses = (await q("SELECT DISTINCT campus FROM fee_invoices ORDER BY campus")) as Record<string, unknown>[];
    const sessions = (await q("SELECT DISTINCT session_name FROM fee_invoices ORDER BY session_name")) as Record<string, unknown>[];
    const classNames = (await q(
      "SELECT name AS className FROM classes UNION SELECT class_name FROM fee_invoices",
    )) as { className: string }[];

    const totals = {
      invoices: reportRows.length,
      balance: round2(reportRows.reduce((a, r) => a + r.balance, 0)),
      male: 0,
      byAging: {
        "0-30": round2(reportRows.filter((r) => r.agingBucket === "0-30").reduce((a, r) => a + r.balance, 0)),
        "31-60": round2(reportRows.filter((r) => r.agingBucket === "31-60").reduce((a, r) => a + r.balance, 0)),
        "61-90": round2(reportRows.filter((r) => r.agingBucket === "61-90").reduce((a, r) => a + r.balance, 0)),
        "90+": round2(reportRows.filter((r) => r.agingBucket === "90+").reduce((a, r) => a + r.balance, 0)),
      },
    };

    return NextResponse.json({
      dateBasis: "Invoice due date <= cutoff date; balance = total - paid_amount; cancelled/voided excluded; future installments and unverified payments reported separately.",
      cutoffDate,
      filters: { campus, className, session, minBalance, aging },
      options: {
        campuses: (campuses as { campus: string }[]).map((c) => c.campus),
        sessions: (sessions as { session_name: string }[]).map((s) => s.session_name),
        classNames: classNames.map((c) => c.className).sort((a, b) => a.localeCompare(b, "en-PK", { numeric: true })),
        agingBuckets: ["0-30", "31-60", "61-90", "90+"],
      },
      rows: reportRows,
      familyGroups,
      futureInstallments,
      unverifiedPayments,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("fee defaulters report failed", err);
    return NextResponse.json({ error: "The fee defaulters report could not be generated." }, { status: 500 });
  }
}
