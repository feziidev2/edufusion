import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Print Fee Vouchers > Family Vouchers (PRD: accounting > print fee
 * vouchers > family vouchers).
 *
 *   "Family select karain > session/month/invoice-status filter > family
 *    ke saare bachon ki issued bills ek PACKED voucher mein: cover page
 *    family summary + har bill ki apni page. Copy counting, bank details
 *    aur QR payment reference preview > print/download. Print se nayi
 *    fee create na ho. Reprint same voucher ID with latest balances and
 *    an as-of timestamp; paid/voided bills clearly stamped."
 *
 * The contract the module keeps:
 *
 *  - One voucher per FAMILY. Issuing it snapshots nothing: every print
 *    re-resolves the family's bills straight from the LIVE books - the
 *    payable the bank pays against is the payable right now.
 *  - Printing never creates a fee, a charge or a payment: the only
 *    table this module writes is `fee_family_vouchers`.
 *  - Paid and voided children bills keep their own clear stamps inside
 *    the packet - they print but can never be deposited.
 */

const BOOKABLE_STATUSES = ["Issued", "Partially Paid", "Overdue", "Paid", "Voided"];
const ADMIN_ROLES = ["admin"];

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

async function stampNow() {
  const [stampRows] = await db.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS ts");
  return (stampRows as unknown as { ts: string }[])[0]?.ts || "";
}

/* ================================= GET ==================================== */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = rawQuery(request);
  const familyCode = text(pickQuery(query, "familyCode"), 20);
  const session = text(pickQuery(query, "session"), 32);
  const month = text(pickQuery(query, "month"), 7);
  const status = text(pickQuery(query, "status"), 24);

  try {
    const where: string[] = ["i.status <> 'Draft'"];
    const params: unknown[] = [];

    if (familyCode) {
      where.push("s.family_code = ?");
      params.push(familyCode);
    }
    if (session) {
      where.push("i.session_name = ?");
      params.push(session);
    }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      where.push("DATE_FORMAT(i.issue_date, '%Y-%m') = ?");
      params.push(month);
    }
    if (status) {
      where.push("i.status = ?");
      params.push(status);
    }

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [optionRows, invoiceRows] = (await Promise.all([
      Promise.all([
        q("SELECT DISTINCT i.session_name AS v FROM fee_invoices i WHERE i.status <> 'Draft' AND i.session_name IS NOT NULL AND i.session_name <> '' ORDER BY v"),
        q("SELECT DISTINCT DATE_FORMAT(i.issue_date, '%Y-%m') AS v FROM fee_invoices i WHERE i.status <> 'Draft' ORDER BY v DESC"),
        q(
          `SELECT DISTINCT s.family_code AS v, COUNT(DISTINCT s.admission_no) AS members
             FROM students s JOIN fee_invoices i ON i.admission_no = s.admission_no
            WHERE i.status <> 'Draft' AND s.family_code IS NOT NULL AND s.family_code <> ''
            GROUP BY s.family_code ORDER BY v LIMIT 300`,
        ),
      ]),
      q(
        `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                s.family_code AS familyCode, i.class_name AS className, i.session_name AS sessionName, i.campus,
                DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                           WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
           FROM fee_invoices i
           JOIN students s ON s.admission_no = i.admission_no
          WHERE ${where.join(" AND ")}
          ORDER BY s.family_code, i.student_name, i.issue_date
          LIMIT 600`,
        params,
      ),
    ])) as unknown as [[{ v: string | null }[], { v: string }[], { v: string; members: number }[]], Record<string, unknown>[]];

    const familyCodes = new Set(
      (optionRows[2] as { v: string; members: number }[])
        .filter((r) => r.v)
        .map((r) => r.v),
    );

    /* group the invoices per family, then enrich each family with its voucher row */
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const row of invoiceRows) {
      const code = String(row.familyCode || "");
      if (!code) continue;
      familyCodes.add(code);
      if (!grouped.has(code)) grouped.set(code, []);
      grouped.get(code)!.push(row);
    }

    const voucherRows = (await q(
      `SELECT id, voucher_no, family_code, copies, print_count,
              DATE_FORMAT(last_printed_at, '%Y-%m-%d %H:%i') AS lastPrinted,
              last_printed_by, last_payable, last_layout
         FROM fee_family_vouchers`,
    )) as unknown as Record<string, unknown>[];
    const voucherByFamily = new Map(voucherRows.map((v) => [String(v.family_code), v]));

    const rows = Array.from(familyCodes)
      .sort()
      .map((code) => {
        const bills = (grouped.get(code) ?? []).map((row) => {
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
          };
        });
        const voucher = voucherByFamily.get(code);
        return {
          familyCode: code,
          campus: String(invoiceRows.find((row) => row.familyCode === code)?.campus || "Main Campus"),
          children: new Set(bills.map((b) => b.admissionNo)).size,
          invoices: bills,
          invoiceCount: bills.length,
          payable: round2(bills.reduce((sum, b) => sum + (b.status === "Paid" || b.status === "Voided" ? 0 : b.outstanding), 0)),
          voucher: voucher
            ? {
                id: Number(voucher.id),
                voucherNo: String(voucher.voucher_no || ""),
                copies: Number(voucher.copies) || 0,
                printCount: Number(voucher.print_count) || 0,
                lastPrintedAt: voucher.lastPrinted ? String(voucher.lastPrinted) : null,
                lastPrintedBy: voucher.last_printed_by ? String(voucher.last_printed_by) : null,
                lastPayable: round2(Number(voucher.last_payable) || 0),
                lastLayout: String(voucher.last_layout || "Standard"),
              }
            : null,
        };
      });

    return NextResponse.json({
      options: {
        sessions: (optionRows[0] as { v: string | null }[]).map((r) => r.v).filter((v): v is string => !!v),
        months: (optionRows[1] as { v: string }[]).map((r) => r.v),
        families: (optionRows[2] as { v: string; members: number }[]).map((r) => ({ familyCode: r.v, members: r.members })),
        statuses: BOOKABLE_STATUSES,
      },
      rows: rows.filter((r) => r.invoices.length > 0),
      counters: {
        familiesFound: rows.filter((r) => r.invoices.length > 0).length,
        vouchersIssued: rows.filter((r) => r.voucher).length,
        reprints: rows.reduce((sum, r) => sum + Math.max(0, (r.voucher?.printCount || 0) - 1), 0),
        payable: round2(rows.reduce((sum, r) => sum + r.payable, 0)),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("family-vouchers GET failed", err);
    return NextResponse.json({ error: "The family voucher register could not be listed." }, { status: 500 });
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
      return NextResponse.json({ error: "Issuing and printing family vouchers needs admin permission." }, { status: 403 });
    }

    /* ------------------------- issue / preview the packet ------------------------- */
    if (kind === "issue") {
      const familyCode = text(body.familyCode, 20);
      if (!familyCode) return NextResponse.json({ error: "Choose the family to voucher first." }, { status: 400 });

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        /* the family must still hold a printable bill */
        const [checkRows] = await connection.query(
          `SELECT COUNT(*) AS n FROM fee_invoices i JOIN students s ON s.admission_no = i.admission_no
            WHERE s.family_code = ? AND i.status <> 'Draft'`,
          [familyCode],
        );
        if (!Number((checkRows as unknown as { n: number }[])[0].n)) {
          await connection.rollback();
          return NextResponse.json({ error: `Family "${familyCode}" has no printable bill right now.` }, { status: 409 });
        }

        const [voucherResult] = await connection.query(
          `SELECT id, voucher_no, copies, print_count, last_printed_by, last_payable, last_layout
             FROM fee_family_vouchers WHERE family_code = ? FOR UPDATE`,
          [familyCode],
        );
        let voucher = (voucherResult as unknown as {
          id: number; voucher_no: string; copies: number; print_count: number;
          last_printed_by: string | null; last_payable: string; last_layout: string;
        }[])[0];

        if (!voucher) {
          await connection.query(
            `INSERT INTO fee_family_vouchers (voucher_no, family_code, campus, children_count, created_by)
             VALUES ('', ?, 'Main Campus', (SELECT COUNT(DISTINCT s.admission_no) FROM students s JOIN fee_invoices i ON i.admission_no = s.admission_no WHERE s.family_code = ? AND i.status <> 'Draft'), ?)`,
            [familyCode, familyCode, actor],
          );
          const [newId] = await connection.query("SELECT LAST_INSERT_ID() AS id");
          const voucherId = Number((newId as unknown as { id: number }[])[0].id);
          const voucherNo = buildReceiptNo("FV", voucherId, todayIso());
          await connection.query("UPDATE fee_family_vouchers SET voucher_no = ? WHERE id = ?", [voucherNo, voucherId]);
          voucher = { id: voucherId, voucher_no: voucherNo, copies: 1, print_count: 0, last_printed_by: null, last_payable: "0.00", last_layout: "Standard" };
        }
        await connection.commit();

        /* the packet reads LIVE */
        const [childRows, invoiceRows, chargeRows, paymentRows] = (await Promise.all([
          db.query(
            `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS className
               FROM students s JOIN fee_invoices i ON i.admission_no = s.admission_no
              WHERE s.family_code = ? AND i.status <> 'Draft'
              GROUP BY s.admission_no, s.full_name, s.grade ORDER BY s.full_name`,
            [familyCode],
          ).then(([r]) => r),
          db.query(
            `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                    i.class_name AS className, i.session_name AS sessionName, i.campus,
                    DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                    i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                    COALESCE(i.void_reason, '') AS voidReason,
                    COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                               WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
               FROM fee_invoices i JOIN students s ON s.admission_no = i.admission_no
              WHERE s.family_code = ? AND i.status <> 'Draft'
              ORDER BY i.student_name, i.issue_date, i.id`,
            [familyCode],
          ).then(([r]) => r),
          db.query(
            `SELECT c.invoice_id, c.fee_head AS feeHead, c.charge_type AS chargeType, c.service_month AS serviceMonth,
                    DATE_FORMAT(c.service_period_start, '%Y-%m-%d') AS periodStart, DATE_FORMAT(c.service_period_end, '%Y-%m-%d') AS periodEnd,
                    c.quantity, c.unit_amount AS unitAmount, c.amount, c.discount_amount AS discountAmount,
                    c.tax_name AS taxName, c.net_amount AS netAmount
               FROM fee_charges c JOIN fee_invoices i ON i.id = c.invoice_id
               JOIN students s ON s.admission_no = i.admission_no
              WHERE s.family_code = ? AND i.status <> 'Draft'
              ORDER BY c.invoice_id, c.id`,
            [familyCode],
          ).then(([r]) => r),
          db.query(
            `SELECT p.invoice_id, p.amount, p.method, COALESCE(p.reference, '') AS reference, p.status,
                    DATE_FORMAT(p.received_at, '%Y-%m-%d %H:%i') AS receivedAt
               FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id
               JOIN students s ON s.admission_no = i.admission_no
              WHERE s.family_code = ? AND i.status <> 'Draft'
              ORDER BY p.received_at, p.id`,
            [familyCode],
          ).then(([r]) => r),
        ])) as [unknown[], unknown[], unknown[], unknown[]];

        const children = (childRows as Record<string, unknown>[]).map((c) => ({
          admissionNo: String(c.admissionNo || ""),
          studentName: String(c.studentName),
          className: String(c.className || ""),
        }));

        const chargeByInvoice = new Map<number, Record<string, unknown>[]>();
        for (const charge of chargeRows as Record<string, unknown>[]) {
          const key = Number(charge.invoice_id);
          if (!chargeByInvoice.has(key)) chargeByInvoice.set(key, []);
          chargeByInvoice.get(key)!.push(charge);
        }
        const paymentsByInvoice = new Map<number, Record<string, unknown>[]>();
        for (const payment of paymentRows as Record<string, unknown>[]) {
          const key = Number(payment.invoice_id);
          if (!paymentsByInvoice.has(key)) paymentsByInvoice.set(key, []);
          paymentsByInvoice.get(key)!.push(payment);
        }

        const invoices = (invoiceRows as Record<string, unknown>[]).map((row) => {
          const invoiceId = Number(row.id);
          const total = round2(Number(row.total) || 0);
          const paid = round2(Number(row.paid) || 0);
          const credits = round2(Number(row.credits) || 0);
          return {
            invoiceId,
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
            voidReason: String(row.voidReason || ""),
            charges: (chargeByInvoice.get(invoiceId) ?? []).map((ch) => ({
              feeHead: String(ch.feeHead),
              chargeType: String(ch.chargeType),
              serviceMonth: String(ch.serviceMonth || ""),
              servicePeriod: `${String(ch.periodStart || "")} -> ${String(ch.periodEnd || "")}`,
              quantity: round2(Number(ch.quantity) || 0),
              unitAmount: round2(Number(ch.unitAmount) || 0),
              amount: round2(Number(ch.amount) || 0),
              discountAmount: round2(Number(ch.discountAmount) || 0),
              netAmount: round2(Number(ch.netAmount) || 0),
            })),
            payments: (paymentsByInvoice.get(invoiceId) ?? []).map((p) => ({
              amount: round2(Number(p.amount) || 0),
              method: String(p.method),
              reference: String(p.reference),
              status: String(p.status),
              receivedAt: String(p.receivedAt || ""),
            })),
          };
        });

        const totals = {
          subtotal: round2(invoices.reduce((sum, inv) => sum + inv.subtotal, 0)),
          discount: round2(invoices.reduce((sum, inv) => sum + inv.discount, 0)),
          total: round2(invoices.reduce((sum, inv) => sum + inv.total, 0)),
          paid: round2(invoices.reduce((sum, inv) => sum + inv.paid, 0)),
          credits: round2(invoices.reduce((sum, inv) => sum + inv.credits, 0)),
          payable: round2(invoices.reduce((sum, inv) => sum + (inv.status === "Paid" || inv.status === "Voided" ? 0 : inv.outstanding), 0)),
        };
        const asOf = await stampNow();

        return NextResponse.json({
          voucher: {
            id: voucher.id,
            voucherNo: voucher.voucher_no,
            copyDate: todayIso(),
            copies: Number(voucher.copies) || 1,
            printCount: Number(voucher.print_count) || 0,
            lastPrintedAt: null,
            lastPrintedBy: voucher.last_printed_by,
            lastPayable: round2(Number(voucher.last_payable) || 0),
            lastLayout: voucher.last_layout,
          },
          family: {
            familyCode,
            campus: children.length && invoices[0] ? invoices[0].campus || "Main Campus" : "Main Campus",
            sessionName: invoices[0]?.sessionName || "",
            childrenCount: children.length,
          },
          children,
          invoices,
          totals,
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
      const payable = round2(Number(body.payable) || 0);
      const at = await stampNow();
      if (!voucherId) return NextResponse.json({ error: "Choose the family voucher to print first." }, { status: 400 });

      const [result] = await db.query(
        `UPDATE fee_family_vouchers
            SET print_count = print_count + ?, copies = ?, last_layout = ?,
                last_payable = ?, last_printed_at = ?, last_printed_by = ?
          WHERE id = ?`,
        [copies, copies, layout, payable, at, actor, voucherId],
      );
      const affected = (result as unknown as { affectedRows: number }).affectedRows;
      if (!affected) return NextResponse.json({ error: "That family voucher no longer exists." }, { status: 404 });

      return NextResponse.json({
        message: `Family voucher printed (${copies} copy set) - family payable shown PKR ${payable.toFixed(2)} as of ${at.slice(0, 16)}.`,
        printedAt: at,
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("family-vouchers POST failed", err);
    return NextResponse.json({ error: "The family voucher action failed." }, { status: 500 });
  }
}
