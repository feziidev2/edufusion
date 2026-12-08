import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Reporting Area > Head Wise Dues Summary (PRD).
 *
 *   "Cutoff/class/head select > each fee head ke charges, credits,
 *    allocated collections aur outstanding > student drill-down.
 *    Payment allocation fee-head wise ho taake total reconcile kare."
 *
 * Contract:
 *  - Charges per fee head come from fee_invoice_items (issued invoices
 *    only, voided excluded). Credits (discounts) are tracked at
 *    invoice level and shown separately so the head-wise totals still
 *    reconcile. Allocated collections come from fee_payment_allocations.
 *  - Drill-down returns per-student charges for a selected fee head.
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
  const head = text(url.searchParams.get("head"), 120);
  const detail = text(url.searchParams.get("detail"), 120);
  const exportCsv = url.searchParams.get("export") === "1";
  if (exportCsv && user.role !== "admin") {
    return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
  }

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    /* --------------------------- drill-down --------------------------- */
    if (detail) {
      const rows = (await q(
        `SELECT fi.admission_no AS admissionNo, fi.student_name AS studentName, fi.class_name AS className,
                fi.campus, fii.amount AS charge, DATE_FORMAT(fi.issue_date, '%Y-%m-%d') AS issueDate,
                DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS dueDate, fi.status
           FROM fee_invoice_items fii
           JOIN fee_invoices fi ON fi.id = fii.invoice_id
          WHERE fii.fee_type = ? AND fi.status <> 'Voided' AND fi.issue_date <= ?
            ${campus ? "AND fi.campus = ?" : ""}
            ${className ? "AND fi.class_name = ?" : ""}
            ${session ? "AND fi.session_name = ?" : ""}
          ORDER BY fi.student_name`,
        [detail, cutoffDate, ...(campus ? [campus] : []), ...(className ? [className] : []), ...(session ? [session] : [])],
      )) as Record<string, unknown>[];
      return NextResponse.json({
        head: detail,
        rows: (rows as Record<string, unknown>[]).map((r) => ({
          admissionNo: String(r.admissionNo),
          studentName: String(r.studentName),
          className: String(r.className),
          campus: String(r.campus),
          charge: round2(Number(r.charge) || 0),
          issueDate: String(r.issueDate || "—"),
          dueDate: String(r.dueDate || "—"),
          status: String(r.status),
        })),
      });
    }

    /* --------------------------- charges per head --------------------------- */
    const where: string[] = ["fi.status <> 'Voided'", "fi.issue_date <= ?"];
    const params: unknown[] = [cutoffDate];
    if (campus) { where.push("fi.campus = ?"); params.push(campus); }
    if (className) { where.push("fi.class_name = ?"); params.push(className); }
    if (session) { where.push("fi.session_name = ?"); params.push(session); }
    if (head) { where.push("fii.fee_type = ?"); params.push(head); }

    const chargeRows = (await q(
      `SELECT fii.fee_type AS feeHead, fi.class_name AS className, fi.campus,
              COUNT(DISTINCT fi.id) AS invoiceCount,
              SUM(fii.amount) AS charges
         FROM fee_invoice_items fii
         JOIN fee_invoices fi ON fi.id = fii.invoice_id
        WHERE ${where.join(" AND ")}
        GROUP BY fii.fee_type, fi.class_name, fi.campus
        ORDER BY fii.fee_type, fi.class_name`,
      params,
    )) as Record<string, unknown>[];

    /* allocated collections per head (from fee_payment_allocations) */
    const allocRows = (await q(
      `SELECT fee_type AS feeHead, SUM(amount) AS allocated
         FROM fee_payment_allocations
        WHERE created_at <= ?
        GROUP BY fee_type`,
      [cutoffDate + " 23:59:59"],
    )) as Record<string, unknown>[];
    const allocMap: Record<string, number> = {};
    for (const a of allocRows as { feeHead: string; allocated: string }[]) {
      allocMap[a.feeHead] = round2(Number(a.allocated) || 0);
    }

    /* invoice-level discounts (credits) per head - distributed proportionally is complex;
       here we report total discount at invoice level separately */
    const discountRows = (await q(
      `SELECT COALESCE(SUM(discount), 0) AS totalDiscount, COALESCE(SUM(total), 0) AS totalInvoiced
         FROM fee_invoices fi
        WHERE fi.status <> 'Voided' AND fi.issue_date <= ?
          ${campus ? "AND fi.campus = ?" : ""}
          ${className ? "AND fi.class_name = ?" : ""}
          ${session ? "AND fi.session_name = ?" : ""}`,
      [cutoffDate, ...(campus ? [campus] : []), ...(className ? [className] : []), ...(session ? [session] : [])],
    )) as Record<string, unknown>[];
    const totalDiscount = round2(Number((discountRows as { totalDiscount: string }[])[0]?.totalDiscount) || 0);
    const totalInvoiced = round2(Number((discountRows as { totalInvoiced: string }[])[0]?.totalInvoiced) || 0);

    const rows = (chargeRows as Record<string, unknown>[]).map((r) => {
      const charges = round2(Number(r.charges) || 0);
      const allocated = allocMap[String(r.feeHead)] || 0;
      // distribute invoice-level discount proportionally to this head's share of total invoiced
      const headShare = totalInvoiced > 0 ? charges / totalInvoiced : 0;
      const credit = round2(totalDiscount * headShare);
      const outstanding = round2(charges - credit - allocated);
      return {
        feeHead: String(r.feeHead),
        className: String(r.className),
        campus: String(r.campus),
        invoiceCount: Number(r.invoiceCount) || 0,
        charges,
        credit,
        allocated,
        outstanding,
      };
    });

    if (exportCsv) {
      const header = "Fee Head,Class,Campus,Charges,Allocated,Outstanding";
      const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
      const body = rows.map((row) => [
        quote(row.feeHead), quote(row.className), quote(row.campus),
        row.charges.toFixed(2), row.allocated.toFixed(2), row.outstanding.toFixed(2),
      ].join(","));
      return new NextResponse([header, ...body, ""].join("\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="head-wise-dues-summary.csv"',
        },
      });
    }

    /* options */
    const campuses = (await q("SELECT DISTINCT campus FROM fee_invoices ORDER BY campus")) as Record<string, unknown>[];
    const sessions = (await q("SELECT DISTINCT session_name FROM fee_invoices ORDER BY session_name")) as Record<string, unknown>[];
    const classNames = (await q(
      "SELECT name AS className FROM classes UNION SELECT class_name FROM fee_invoices WHERE class_name IS NOT NULL AND class_name <> ''",
    )) as { className: string }[];
    const heads = (await q("SELECT DISTINCT fee_type FROM fee_invoice_items ORDER BY fee_type")) as Record<string, unknown>[];

    const totals = {
      charges: round2(rows.reduce((a, r) => a + r.charges, 0)),
      credit: round2(rows.reduce((a, r) => a + r.credit, 0)),
      allocated: round2(rows.reduce((a, r) => a + r.allocated, 0)),
      outstanding: round2(rows.reduce((a, r) => a + r.outstanding, 0)),
    };

    return NextResponse.json({
      dateBasis: "Invoice issue date <= cutoff date; charges from fee_invoice_items (voided excluded); allocated collections from fee_payment_allocations; credits = invoice-level discounts distributed proportionally.",
      cutoffDate,
      filters: { campus, className, session, head },
      options: {
        campuses: (campuses as { campus: string }[]).map((c) => c.campus),
        sessions: (sessions as { session_name: string }[]).map((s) => s.session_name),
        classNames: classNames.map((c) => c.className).sort((a, b) => a.localeCompare(b, "en-PK", { numeric: true })),
        heads: (heads as { fee_type: string }[]).map((h) => h.fee_type),
      },
      rows,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("head wise dues report failed", err);
    return NextResponse.json({ error: "The head wise dues report could not be generated." }, { status: 500 });
  }
}
