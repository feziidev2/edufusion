import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Voucher Reports > Student Voucher Report (PRD: accounting > print fee
 * vouchers > voucher reports).
 *
 *   "Period/class/status filter > invoice/voucher number, student, issued
 *    date, billed, paid, balance, last printed date aur print count >
 *    drill down > export. Not Printed, Printed, Paid aur Overdue filters
 *    hon."
 *
 * The report is READ-ONLY evidence of the voucher history: every row is
 * one invoice with its voucher beside it - the voucher number that was
 * issued for it, how many times that SAME voucher was printed, the last
 * print date, and the live arithmetic (billed / paid / balance). The four
 * report filters answer the register's real questions:
 *
 *   - NOT PRINTED: the bill exists but no deposit paper has left the desk.
 *   - PRINTED:     the voucher has left - at least once, possibly reprints.
 *   - PAID:        fully received.
 *   - OVERDUE:     the due date passed with a balance still owed.
 *
 * Drill-down expands one invoice's charges, payments and the voucher's
 * bookkeeping. Export carries exactly the filtered rows to CSV. Nothing
 * is written; printing a voucher stays in the Vouchers screens.
 */

const REPORT_FILTERS = ["All", "Not Printed", "Printed", "Paid", "Overdue"];
const CREDIT_EXPRESSION =
  "COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0)";

/** The server's today, as YYYY-MM-DD - the overdue comparison happens in JS per row. */
function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/* ================================= GET ==================================== */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = rawQuery(request);
  const period = text(pickQuery(query, "period"), 7);
  const className = text(pickQuery(query, "class"), 60);
  const reportFilter = text(pickQuery(query, "filter"), 24) || "All";
  const search = text(pickQuery(query, "search"), 80);
  const detailId = Number(pickQuery(query, "detail"));

  /* ------------------------- one invoice drill-down ------------------------- */
  if (detailId) {
    try {
      const [invoiceRows, chargeRows, paymentRows, voucherRows] = (await Promise.all([
        db.query(
          `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                  i.class_name AS className, i.session_name AS sessionName, i.campus,
                  DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                  i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                  COALESCE(i.void_reason, '') AS voidReason, ${CREDIT_EXPRESSION} AS credits
             FROM fee_invoices i WHERE i.id = ?`,
          [detailId],
        ).then(([r]) => r),
        db.query(
          `SELECT fee_head AS feeHead, charge_type AS chargeType, service_month AS serviceMonth,
                  DATE_FORMAT(service_period_start, '%Y-%m-%d') AS periodStart, DATE_FORMAT(service_period_end, '%Y-%m-%d') AS periodEnd,
                  quantity, unit_amount AS unitAmount, amount, discount_amount AS discountAmount, net_amount AS netAmount
             FROM fee_charges WHERE invoice_id = ? ORDER BY id`,
          [detailId],
        ).then(([r]) => r),
        db.query(
          `SELECT amount, method, COALESCE(reference, '') AS reference, status,
                  DATE_FORMAT(received_at, '%Y-%m-%d %H:%i') AS receivedAt
             FROM fee_payments WHERE invoice_id = ? ORDER BY received_at, id`,
          [detailId],
        ).then(([r]) => r),
        db.query(
          `SELECT voucher_no AS voucherNo, copies, print_count AS printCount,
                  DATE_FORMAT(last_printed_at, '%Y-%m-%d %H:%i') AS lastPrinted,
                  COALESCE(last_printed_by, '') AS lastPrintedBy, last_outstanding AS lastOutstanding,
                  last_layout AS lastLayout, DATE_FORMAT(created_at, '%Y-%m-%d') AS issued
             FROM fee_vouchers WHERE invoice_id = ?`,
          [detailId],
        ).then(([r]) => r),
      ])) as [unknown[], unknown[], unknown[], unknown[]];

      const inv = (invoiceRows as Record<string, unknown>[])[0];
      if (!inv) return NextResponse.json({ error: "That invoice no longer exists." }, { status: 404 });

      const total = round2(Number(inv.total) || 0);
      const paid = round2(Number(inv.paid) || 0);
      const credits = round2(Number(inv.credits) || 0);
      const voucher = (voucherRows as Record<string, unknown>[])[0] ?? null;

      return NextResponse.json({
        invoice: {
          id: detailId,
          invoiceNo: String(inv.invoiceNo),
          admissionNo: String(inv.admissionNo || ""),
          studentName: String(inv.studentName),
          className: String(inv.className || ""),
          sessionName: String(inv.sessionName || ""),
          campus: String(inv.campus || ""),
          issueDate: String(inv.issueDate || ""),
          dueDate: String(inv.dueDate || ""),
          subtotal: round2(Number(inv.subtotal) || 0),
          discount: round2(Number(inv.discount) || 0),
          taxAmount: round2(Number(inv.taxAmount) || 0),
          total,
          paid,
          credits,
          balance: round2(Math.max(0, total - paid - credits)),
          status: String(inv.status),
          voidReason: String(inv.voidReason || ""),
        },
        voucher: voucher
          ? {
              voucherNo: String(voucher.voucherNo || ""),
              copies: Number(voucher.copies) || 0,
              printCount: Number(voucher.printCount) || 0,
              lastPrinted: voucher.lastPrinted ? String(voucher.lastPrinted) : null,
              lastPrintedBy: String(voucher.lastPrintedBy || ""),
              lastOutstanding: round2(Number(voucher.lastOutstanding) || 0),
              lastLayout: String(voucher.lastLayout || "Standard"),
              issued: String(voucher.issued || ""),
            }
          : null,
        charges: (chargeRows as Record<string, unknown>[]).map((c) => ({
          feeHead: String(c.feeHead),
          chargeType: String(c.chargeType),
          serviceMonth: String(c.serviceMonth || ""),
          servicePeriod: `${String(c.periodStart || "")} -> ${String(c.periodEnd || "")}`,
          quantity: round2(Number(c.quantity) || 0),
          unitAmount: round2(Number(c.unitAmount) || 0),
          amount: round2(Number(c.amount) || 0),
          discountAmount: round2(Number(c.discountAmount) || 0),
          netAmount: round2(Number(c.netAmount) || 0),
        })),
        payments: (paymentRows as Record<string, unknown>[]).map((p) => ({
          amount: round2(Number(p.amount) || 0),
          method: String(p.method),
          reference: String(p.reference),
          status: String(p.status),
          receivedAt: String(p.receivedAt || ""),
        })),
      });
    } catch (err) {
      console.error("student-voucher-report detail failed", err);
      return NextResponse.json({ error: "The invoice detail could not be opened." }, { status: 500 });
    }
  }

  try {
    const baseWhere: string[] = ["i.status <> 'Draft'"];
    const baseParams: unknown[] = [];
    if (period && /^\d{4}-\d{2}$/.test(period)) {
      baseWhere.push("DATE_FORMAT(i.issue_date, '%Y-%m') = ?");
      baseParams.push(period);
    }
    if (className) {
      baseWhere.push("i.class_name = ?");
      baseParams.push(className);
    }
    if (search) {
      baseWhere.push("(i.invoice_no LIKE ? OR i.student_name LIKE ? OR i.admission_no LIKE ? OR v.voucher_no LIKE ?)");
      baseParams.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    /* the four report filters ride on top of the period/class/search base */
    const reportWhere: string[] = [];
    if (reportFilter === "Not Printed") {
      reportWhere.push("(v.id IS NULL OR v.print_count = 0)");
    } else if (reportFilter === "Printed") {
      reportWhere.push("v.print_count > 0");
    } else if (reportFilter === "Paid") {
      reportWhere.push("i.status = 'Paid'");
    } else if (reportFilter === "Overdue") {
      reportWhere.push(
        `(i.status = 'Overdue' OR (i.due_date < CURRENT_DATE AND i.status IN ('Issued', 'Partially Paid') AND i.total - i.paid_amount - ${CREDIT_EXPRESSION} > 0.005))`,
      );
    }

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [optionRows, rowRows, countRows] = (await Promise.all([
      Promise.all([
        q(
          "SELECT DISTINCT DATE_FORMAT(i.issue_date, '%Y-%m') AS v FROM fee_invoices i WHERE i.status <> 'Draft' ORDER BY v DESC",
        ),
        q(
          `SELECT name AS v FROM (
             SELECT c.name, c.id AS sort_order FROM classes c WHERE c.archived_at IS NULL AND c.name <> ''
             UNION ALL
             SELECT DISTINCT i.class_name, NULL FROM fee_invoices i
              WHERE i.status <> 'Draft' AND i.class_name IS NOT NULL AND i.class_name <> ''
           ) class_names GROUP BY name ORDER BY MIN(sort_order) IS NULL, MIN(sort_order), name`,
        ),
      ]),
      q(
        `SELECT i.id, i.invoice_no AS invoiceNo, v.voucher_no AS voucherNo, i.admission_no AS admissionNo,
                i.student_name AS studentName, i.class_name AS className, i.session_name AS sessionName, i.campus,
                DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                i.status, i.subtotal, i.discount, i.total, i.paid_amount AS paid,
                ${CREDIT_EXPRESSION} AS credits,
                COALESCE(v.print_count, 0) AS printCount,
                v.last_layout AS lastLayout,
                COALESCE(DATE_FORMAT(v.last_printed_at, '%Y-%m-%d %H:%i'), '') AS lastPrinted
           FROM fee_invoices i
      LEFT JOIN fee_vouchers v ON v.invoice_id = i.id
          WHERE ${baseWhere.join(" AND ")} ${reportWhere.length ? `AND ${reportWhere.join(" AND ")}` : ""}
          ORDER BY i.issue_date DESC, i.id DESC
          LIMIT 600`,
        [...baseParams],
      ),
      q(
        `SELECT i.status,
                (v.id IS NULL OR v.print_count = 0) AS notPrinted,
                (v.print_count > 0) AS printed,
                IF(i.due_date < CURRENT_DATE AND i.status IN ('Issued', 'Partially Paid')
                   AND i.total - i.paid_amount - ${CREDIT_EXPRESSION} > 0.005, 1, 0) AS overdue,
                i.total, i.paid_amount AS paid,
                (i.total - i.paid_amount - ${CREDIT_EXPRESSION}) AS balance
           FROM fee_invoices i
      LEFT JOIN fee_vouchers v ON v.invoice_id = i.id
          WHERE ${baseWhere.join(" AND ")}`,
        [...baseParams],
      ),
    ])) as unknown as [[{ v: string }[], { v: string | null }[]], Record<string, unknown>[], Record<string, unknown>[]];

    const rows = rowRows.map((row) => {
      const billed = round2(Number(row.total) || 0);
      const paid = round2(Number(row.paid) || 0);
      const credits = round2(Number(row.credits) || 0);
      const printCount = Number(row.printCount) || 0;
      const status = String(row.status);
      const voucherState = printCount > 0 ? "Printed" : "Not Printed";
      const overdue =
        status === "Overdue" ||
        (String(row.dueDate || "").slice(0, 10) < todayIso() &&
          ["Issued", "Partially Paid"].includes(status) &&
          billed - paid - credits > 0.005);
      return {
        invoiceId: Number(row.id),
        invoiceNo: String(row.invoiceNo),
        voucherNo: String(row.voucherNo || ""),
        admissionNo: String(row.admissionNo || ""),
        studentName: String(row.studentName),
        className: String(row.className || ""),
        sessionName: String(row.sessionName || ""),
        campus: String(row.campus || ""),
        issueDate: String(row.issueDate || ""),
        dueDate: String(row.dueDate || ""),
        status,
        voucherState,
        billed,
        paid,
        credits,
        balance: round2(Math.max(0, billed - paid - credits)),
        printCount,
        lastPrinted: String(row.lastPrinted || ""),
        lastLayout: String(row.lastLayout || ""),
        overdueFlag: overdue,
      };
    });

    const counters = {
      invoices: countRows.length,
      printed: countRows.filter((r) => Number(r.printed) === 1).length,
      notPrinted: countRows.filter((r) => Number(r.notPrinted) === 1).length,
      paid: countRows.filter((r) => String(r.status) === "Paid").length,
      overdue: countRows.filter((r) => Number(r.overdue) === 1).length,
      billed: round2(countRows.reduce((sum, r) => sum + Number(r.total || 0), 0)),
      paidAmount: round2(countRows.reduce((sum, r) => sum + Number(r.paid || 0), 0)),
      balance: round2(
        Math.max(
          0,
          countRows.reduce((sum, r) => sum + Math.max(0, Number(r.balance || 0)), 0),
        ),
      ),
    };

    return NextResponse.json({
      options: {
        periods: (optionRows[0] as { v: string }[]).map((r) => r.v),
        classes: (optionRows[1] as { v: string | null }[]).map((r) => r.v).filter((v): v is string => !!v),
        filters: REPORT_FILTERS,
      },
      rows,
      counters,
      userRole: user.role,
    });
  } catch (err) {
    console.error("student-voucher-report GET failed", err);
    return NextResponse.json({ error: "The voucher report could not be listed." }, { status: 500 });
  }
}
