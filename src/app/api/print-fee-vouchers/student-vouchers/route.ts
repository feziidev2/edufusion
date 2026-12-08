import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Print Fee Vouchers > Student Vouchers (PRD: accounting > print fee vouchers
 * > student vouchers).
 *
 *   "Session/month/class/student aur invoice status select > issued invoice
 *    choose > layout, copies, bank details aur QR payment reference preview >
 *    print/download. Voucher generated from existing invoice; print se nayi
 *    fee create na ho. Reprint same voucher ID with latest balance/as-of
 *    timestamp; paid/voided clearly stamped."
 *
 * The contract the module keeps:
 *
 *  - A voucher is an ATTESTED VIEW of a fee invoice. It is issued from an
 *    invoice that already exists - printing never creates a fee, never adds
 *    a charge, a payment row or a ledger entry, and never changes the
 *    invoice status. The only table this module writes is `fee_vouchers`,
 *    the bookkeeping of what was printed and when.
 *  - ONE voucher per invoice. A reprint reuses the SAME voucher number;
 *    the fresh outstanding and the as-of timestamp travel with every print,
 *    and the print count records the difference.
 *  - Paid / voided bills are still printable - the document carries a clear
 *    PAID or VOIDED stamp instead of a payable amount, so a stale voucher
 *    can never be deposited.
 */

const BOOKABLE_STATUSES = ["Issued", "Partially Paid", "Overdue", "Paid", "Voided"];
const ADMIN_ROLES = ["admin"];

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

async function stampNow() {
  const [stampRows] = await db.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS ts");
  const ts = (stampRows as unknown as { ts: string }[])[0]?.ts || "";
  return ts;
}

/** The stamp an invoice earns on the voucher at print time. */
function stampFor(invoice: { status: string }) {
  return invoice.status; // Paid / Voided / Overdue / Partially Paid / Issued
}

function voucherOf(row: Record<string, unknown>) {
  if (!row.voucherId) return null;
  return {
    id: Number(row.voucherId),
    voucherNo: String(row.voucherNo || ""),
    copies: Number(row.voucherCopies) || 0,
    printCount: Number(row.voucherPrintCount) || 0,
    lastPrintedAt: row.voucherLastPrintedAt ? String(row.voucherLastPrintedAt) : null,
    lastPrintedBy: row.voucherLastPrintedBy ? String(row.voucherLastPrintedBy) : null,
    lastOutstanding: round2(Number(row.voucherLastOutstanding) || 0),
    lastLayout: String(row.voucherLastLayout || "Standard"),
  };
}

/* ================================= GET ==================================== */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = rawQuery(request);
  const session = text(pickQuery(query, "session"), 32);
  const month = text(pickQuery(query, "month"), 7); // YYYY-MM
  const className = text(pickQuery(query, "class") || pickQuery(query, "className"), 60);
  const admissionNo = text(pickQuery(query, "admissionNo"), 32);
  const status = text(pickQuery(query, "status"), 24);

  try {
    const where: string[] = ["i.status <> 'Draft'"];
    const params: unknown[] = [];

    if (session) {
      where.push("i.session_name = ?");
      params.push(session);
    }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      where.push("DATE_FORMAT(i.issue_date, '%Y-%m') = ?");
      params.push(month);
    }
    if (className) {
      where.push("i.class_name = ?");
      params.push(className);
    }
    if (admissionNo) {
      where.push("i.admission_no = ?");
      params.push(admissionNo);
    }
    if (status) {
      where.push("i.status = ?");
      params.push(status);
    }

    const baseWhere = where.join(" AND ");

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [optionRows, invoiceRows] = (await Promise.all([
      Promise.all([
        q("SELECT DISTINCT i.session_name AS v FROM fee_invoices i WHERE i.status <> 'Draft' AND i.session_name IS NOT NULL AND i.session_name <> '' ORDER BY v"),
        q("SELECT DISTINCT DATE_FORMAT(i.issue_date, '%Y-%m') AS v FROM fee_invoices i WHERE i.status <> 'Draft' ORDER BY v DESC"),
        q(`SELECT name AS v FROM (
             SELECT c.name, c.id AS sort_order FROM classes c WHERE c.archived_at IS NULL AND c.name <> ''
             UNION ALL
             SELECT DISTINCT i.class_name, NULL FROM fee_invoices i
              WHERE i.status <> 'Draft' AND i.class_name IS NOT NULL AND i.class_name <> ''
           ) class_names GROUP BY name ORDER BY MIN(sort_order) IS NULL, MIN(sort_order), name`),
        q("SELECT DISTINCT i.admission_no AS admissionNo, i.student_name AS studentName FROM fee_invoices i WHERE i.status <> 'Draft' AND i.admission_no IS NOT NULL AND i.admission_no <> '' ORDER BY admissionNo LIMIT 400"),
      ]),
      q(
        `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                i.class_name AS className, i.session_name AS sessionName, i.campus,
                DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                           WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits,
                v.id AS voucherId, v.voucher_no AS voucherNo, v.copies AS voucherCopies,
                v.print_count AS voucherPrintCount, DATE_FORMAT(v.last_printed_at, '%Y-%m-%d %H:%i') AS voucherLastPrintedAt,
                v.last_printed_by AS voucherLastPrintedBy, v.last_outstanding AS voucherLastOutstanding,
                v.last_layout AS voucherLastLayout
           FROM fee_invoices i
      LEFT JOIN fee_vouchers v ON v.invoice_id = i.id
          WHERE ${baseWhere}
          ORDER BY i.issue_date DESC, i.id DESC
          LIMIT 400`,
        params,
      ),
    ])) as unknown as [[{ v: string }[], { v: string }[], { v: string }[], { admissionNo: string; studentName: string }[]], Record<string, unknown>[]];

    const rows = invoiceRows.map((row) => {
      const total = round2(Number(row.total) || 0);
      const paid = round2(Number(row.paid) || 0);
      const credits = round2(Number(row.credits) || 0);
      return {
        invoiceId: Number(row.id),
        invoiceNo: String(row.invoiceNo),
        admissionNo: String(row.admissionNo || ""),
        studentName: String(row.studentName),
        className: String(row.className || ""),
        sessionName: String(row.sessionName || ""),
        campus: String(row.campus || ""),
        issueDate: String(row.issueDate || ""),
        dueDate: String(row.dueDate || ""),
        subtotal: round2(Number(row.subtotal) || 0),
        discount: round2(Number(row.discount) || 0),
        taxAmount: round2(Number(row.taxAmount) || 0),
        total,
        paid,
        credits,
        outstanding: round2(Math.max(0, total - paid - credits)),
        status: String(row.status),
        voucher: voucherOf(row),
      };
    });

    return NextResponse.json({
      options: {
        sessions: (optionRows[0] as { v: string }[]).map((r) => r.v),
        months: (optionRows[1] as { v: string }[]).map((r) => r.v),
        classes: (optionRows[2] as { v: string }[]).map((r) => r.v),
        students: (optionRows[3] as { admissionNo: string; studentName: string }[]).map((r) => ({
          admissionNo: r.admissionNo,
          studentName: r.studentName,
        })),
        statuses: BOOKABLE_STATUSES,
      },
      rows,
      counters: {
        invoicesFound: rows.length,
        vouchersIssued: rows.filter((r) => r.voucher).length,
        reprints: rows.reduce((sum, r) => sum + Math.max(0, (r.voucher?.printCount || 0) - 1), 0),
        payable: round2(rows.reduce((sum, r) => sum + (r.status === "Paid" || r.status === "Voided" ? 0 : r.outstanding), 0)),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("student-vouchers GET failed", err);
    return NextResponse.json({ error: "The voucher register could not be listed." }, { status: 500 });
  }
}

/* ================================ POST ==================================== */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);

    if (!ADMIN_ROLES.includes(user.role)) {
      return NextResponse.json({ error: "Issuing and printing fee vouchers needs admin permission." }, { status: 403 });
    }

    /* ------------------------- issue / preview a voucher ------------------------- */
    if (kind === "issue") {
      const invoiceId = Number(body.invoiceId);
      if (!invoiceId) return NextResponse.json({ error: "Choose the invoice to voucher first." }, { status: 400 });

      /* the voucher is built from the LIVE books - one read transaction */
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const [invoiceResult] = await connection.query(
          `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                  i.class_name AS className, i.session_name AS sessionName, i.campus,
                  DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                  i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                  i.notes, i.created_by AS createdBy,
                  COALESCE(i.issued_at, '') AS issuedAt, COALESCE(i.issued_by, '') AS issuedBy,
                  COALESCE(i.voided_at, '') AS voidedAt, COALESCE(i.voided_by, '') AS voidedBy,
                  COALESCE(i.void_reason, '') AS voidReason,
                  COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                             WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
             FROM fee_invoices i WHERE i.id = ? FOR UPDATE`,
          [invoiceId],
        );
        const invoiceList = invoiceResult as unknown as Record<string, unknown>[];
        const inv = invoiceList[0];
        if (!inv) {
          await connection.rollback();
          return NextResponse.json({ error: "That invoice no longer exists." }, { status: 404 });
        }
        if (inv.status === "Draft") {
          await connection.rollback();
          return NextResponse.json({ error: "Issue the invoice first - a Draft bill cannot carry a voucher." }, { status: 409 });
        }

        /* one voucher per invoice: create it once here, reprints reuse it */
        const [voucherResult] = await connection.query(
          `SELECT id, voucher_no, copies, print_count, last_printed_at, last_printed_by, last_outstanding, last_layout
             FROM fee_vouchers WHERE invoice_id = ? FOR UPDATE`,
          [invoiceId],
        );
        let voucher = (voucherResult as unknown as {
          id: number; voucher_no: string; copies: number; print_count: number;
          last_printed_at: string | null; last_printed_by: string | null;
          last_outstanding: string; last_layout: string;
        }[])[0];

        if (!voucher) {
          await connection.query(
            `INSERT INTO fee_vouchers (voucher_no, invoice_id, invoice_no, admission_no, student_name, created_by)
             VALUES ('', ?, ?, ?, ?, ?)`,
            [invoiceId, inv.invoiceNo, inv.admissionNo || "", inv.studentName, actor],
          );
          const [newId] = await connection.query("SELECT LAST_INSERT_ID() AS id");
          const voucherId = Number((newId as unknown as { id: number }[])[0].id);
          const voucherNo = buildReceiptNo("VCH", voucherId, todayIso());
          await connection.query("UPDATE fee_vouchers SET voucher_no = ? WHERE id = ?", [voucherNo, voucherId]);
          voucher = {
            id: voucherId, voucher_no: voucherNo, copies: 1, print_count: 0,
            last_printed_at: null, last_printed_by: null, last_outstanding: "0.00", last_layout: "Standard",
          };
        }
        await connection.commit();

        /* the document itself reads LIVE, outside the issuing transaction */
        const chargeQuery = db
          .query(
            `SELECT fee_head AS feeHead, charge_type AS chargeType, service_month AS serviceMonth,
                    DATE_FORMAT(service_period_start, '%Y-%m-%d') AS servicePeriodStart,
                    DATE_FORMAT(service_period_end, '%Y-%m-%d') AS servicePeriodEnd,
                    quantity, unit_amount AS unitAmount, amount, discount_amount AS discountAmount,
                    tax_name AS taxName, tax_rate AS taxRate, tax_amount AS taxAmount, net_amount AS netAmount
               FROM fee_charges WHERE invoice_id = ? ORDER BY id`,
            [invoiceId],
          )
          .then(([r]) => r as unknown[]);
        const paymentQuery = db
          .query(
            `SELECT amount, method, COALESCE(reference, '') AS reference, status,
                    DATE_FORMAT(received_at, '%Y-%m-%d %H:%i') AS receivedAt,
                    COALESCE(notes, '') AS notes
               FROM fee_payments WHERE invoice_id = ? ORDER BY received_at, id`,
            [invoiceId],
          )
          .then(([r]) => r as unknown[]);
        const [chargeResult, paymentResult] = await Promise.all([chargeQuery, paymentQuery]);

        const total = round2(Number(inv.total) || 0);
        const paid = round2(Number(inv.paid) || 0);
        const credits = round2(Number(inv.credits) || 0);
        const outstanding = round2(Math.max(0, total - paid - credits));
        const asOf = await stampNow();

        return NextResponse.json({
          voucher: {
            id: voucher.id,
            voucherNo: voucher.voucher_no,
            copyDate: String(todayIso()),
            copies: Number(voucher.copies) || 1,
            printCount: Number(voucher.print_count) || 0,
            lastPrintedAt: voucher.last_printed_at,
            lastPrintedBy: voucher.last_printed_by,
            lastOutstanding: round2(Number(voucher.last_outstanding) || 0),
            lastLayout: voucher.last_layout,
          },
          invoice: {
            id: invoiceId,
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
            outstanding,
            status: String(inv.status),
            notes: String(inv.notes || ""),
            voidReason: String(inv.voidReason || ""),
          },
          charges: (chargeResult as unknown as Record<string, unknown>[]).map((c) => ({
            feeHead: String(c.feeHead),
            chargeType: String(c.chargeType),
            serviceMonth: String(c.serviceMonth || ""),
            servicePeriod: `${String(c.servicePeriodStart || "")} -> ${String(c.servicePeriodEnd || "")}`,
            quantity: round2(Number(c.quantity) || 0),
            unitAmount: round2(Number(c.unitAmount) || 0),
            amount: round2(Number(c.amount) || 0),
            discountAmount: round2(Number(c.discountAmount) || 0),
            taxName: String(c.taxName || ""),
            taxAmount: round2(Number(c.taxAmount) || 0),
            netAmount: round2(Number(c.netAmount) || 0),
          })),
          payments: (paymentResult as unknown as Record<string, unknown>[]).map((p) => ({
            amount: round2(Number(p.amount) || 0),
            method: String(p.method),
            reference: String(p.reference),
            status: String(p.status),
            receivedAt: String(p.receivedAt || ""),
            notes: String(p.notes || ""),
          })),
          stamp: stampFor({ status: String(inv.status) }),
          asOf,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* ------------------------- log a print / reprint ------------------------- */
    if (kind === "print-log") {
      const voucherId = Number(body.voucherId);
      const copies = Math.max(1, Math.min(3, Number(body.copies) || 1));
      const layout = text(body.layout, 30) || "Standard";
      const outstanding = round2(Number(body.outstanding) || 0);
      const at = await stampNow();
      if (!voucherId) return NextResponse.json({ error: "Choose the voucher to print first." }, { status: 400 });

      const [result] = await db.query(
        `UPDATE fee_vouchers
            SET print_count = print_count + ?, copies = ?, last_layout = ?,
                last_outstanding = ?, last_printed_at = ?, last_printed_by = ?
          WHERE id = ?`,
        [copies, copies, layout, outstanding, at, actor, voucherId],
      );
      const affected = (result as unknown as { affectedRows: number }).affectedRows;
      if (!affected) return NextResponse.json({ error: "That voucher no longer exists." }, { status: 404 });

      return NextResponse.json({
        message: `Voucher printed (${copies} copy set) - balance shown PKR ${outstanding.toFixed(2)} as of ${at.slice(0, 16)}.`,
        printedAt: at,
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("student-vouchers POST failed", err);
    return NextResponse.json({ error: "The voucher action failed." }, { status: 500 });
  }
}
