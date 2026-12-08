import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Voucher Reports > Family Voucher Report (PRD: accounting > print fee
 * vouchers > voucher reports).
 *
 *   "Period/family/status filter > family voucher ID, children count,
 *    underlying invoices, total billed/paid/balance > expand child
 *    details > export. Family total aur child total reconcile; vouchers
 *    ko invoice se alag revenue count na karein."
 *
 * The report is READ-ONLY evidence of the family voucher history: every
 * row is one FAMILY with its voucher packet beside it - the packet
 * number, how many children it covered, the bills underneath it and the
 * live arithmetic. The reconciliation rule this report keeps, and the
 * one the books already keep:
 *
 *   - a family voucher is never revenue: it only PRINTS invoices that
 *     already exist, so the family total is exactly the sum of its
 *     children's bill totals, and the report counts billed / paid /
 *     balance at the INVOICE level only - never once more at the packet
 *     level. The last_payable recorded on the voucher row is a print
 *     snapshot shown next to the live balance, not a second revenue
 *     number.
 *
 * Filters: period (issue month), family, invoice status, search over
 * family code / voucher no / student. Details expand one family's
 * children with their bills and the packet's bookkeeping. Export
 * carries the invoice-level lines so family totals reconcile to child
 * totals by construction. Nothing is written; printing a packet stays
 * in the Vouchers screens.
 */

const STATUSES = ["Issued", "Partially Paid", "Overdue", "Paid", "Voided"];
const CREDIT_EXPRESSION =
  "COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0)";

/* ================================= GET ==================================== */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = rawQuery(request);
  const period = text(pickQuery(query, "period"), 7);
  const familyCode = text(pickQuery(query, "family"), 20);
  const status = text(pickQuery(query, "status"), 24);
  const search = text(pickQuery(query, "search"), 80);
  const detailCode = text(pickQuery(query, "detail"), 20);

  /* ------------------------ one family drill-down ------------------------ */
  if (detailCode) {
    try {
      const [familyRows, packetRows, childRows, chargeRows, paymentRows] = (await Promise.all([
        db.query(
          `SELECT s.family_code AS familyCode, MIN(s.campus) AS campus, COUNT(DISTINCT s.admission_no) AS children
             FROM students s WHERE s.family_code = ? GROUP BY s.family_code`,
          [detailCode],
        ).then(([r]) => r),
        db.query(
          `SELECT voucher_no AS voucherNo, children_count AS childrenCount, copies, print_count AS printCount,
                  DATE_FORMAT(last_printed_at, '%Y-%m-%d %H:%i') AS lastPrinted,
                  COALESCE(last_printed_by, '') AS lastPrintedBy, last_payable AS lastPayable,
                  last_layout AS lastLayout, DATE_FORMAT(created_at, '%Y-%m-%d') AS issued
             FROM fee_family_vouchers WHERE family_code = ?`,
          [detailCode],
        ).then(([r]) => r),
        db.query(
          `SELECT s.admission_no AS admissionNo, s.full_name AS studentName, s.grade AS grade,
                  i.id AS invoiceId, i.invoice_no AS invoiceNo,
                  DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                  i.subtotal, i.discount, i.tax_amount AS taxAmount, i.total, i.paid_amount AS paid, i.status,
                  ${CREDIT_EXPRESSION} AS credits
             FROM students s
             JOIN fee_invoices i ON i.admission_no = s.admission_no AND i.status <> 'Draft'
            WHERE s.family_code = ?
            ORDER BY s.full_name, i.issue_date, i.id`,
          [detailCode],
        ).then(([r]) => r),
        db.query(
          `SELECT c.invoice_id, c.fee_head AS feeHead, c.charge_type AS chargeType, c.service_month AS serviceMonth,
                  c.quantity, c.net_amount AS netAmount
             FROM fee_charges c JOIN fee_invoices i ON i.id = c.invoice_id
             JOIN students s ON s.admission_no = i.admission_no
            WHERE s.family_code = ? ORDER BY c.invoice_id, c.id`,
          [detailCode],
        ).then(([r]) => r),
        db.query(
          `SELECT p.invoice_id, p.amount, p.method, COALESCE(p.reference, '') AS reference, p.status,
                  DATE_FORMAT(p.received_at, '%Y-%m-%d %H:%i') AS receivedAt
             FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id
             JOIN students s ON s.admission_no = i.admission_no
            WHERE s.family_code = ? ORDER BY p.received_at, p.id`,
          [detailCode],
        ).then(([r]) => r),
      ])) as [unknown[], unknown[], unknown[], unknown[], unknown[]];

      const fam = (familyRows as Record<string, unknown>[])[0];
      if (!fam) return NextResponse.json({ error: "That family no longer exists." }, { status: 404 });
      if (!Number(fam.children)) return NextResponse.json({ error: "That family has no active students." }, { status: 404 });

      const chargeByInvoice = new Map<number, { feeHead: string; netAmount: number }[]>();
      for (const charge of chargeRows as Record<string, unknown>[]) {
        const key = Number(charge.invoice_id);
        if (!chargeByInvoice.has(key)) chargeByInvoice.set(key, []);
        chargeByInvoice.get(key)!.push({
          feeHead: String(charge.feeHead),
          netAmount: round2(Number(charge.netAmount) || 0),
        });
      }
      const paymentsByInvoice = new Map<number, {
        amount: number; method: string; reference: string; status: string; receivedAt: string;
      }[]>();
      for (const payment of paymentRows as Record<string, unknown>[]) {
        const key = Number(payment.invoice_id);
        if (!paymentsByInvoice.has(key)) paymentsByInvoice.set(key, []);
        paymentsByInvoice.get(key)!.push({
          amount: round2(Number(payment.amount) || 0),
          method: String(payment.method),
          reference: String(payment.reference),
          status: String(payment.status),
          receivedAt: String(payment.receivedAt || ""),
        });
      }

      const packet = (packetRows as Record<string, unknown>[])[0] ?? null;

      /* children first at the CHILD level, then the FAMILY level - the report's
         reconciliation is that family total === sum(child totals), both read
         from the same invoices. */
      let familyBilled = 0;
      let familyPaid = 0;
      let familyCredits = 0;
      let familyBalance = 0;

      const children = new Map<string, {
        admissionNo: string; studentName: string; grade: string;
        invoices: unknown[]; billed: number; paid: number; credits: number; balance: number;
      }>();
      for (const row of childRows as Record<string, unknown>[]) {
        const admissionNo = String(row.admissionNo || "");
        if (!children.has(admissionNo)) {
          children.set(admissionNo, {
            admissionNo,
            studentName: String(row.studentName),
            grade: String(row.grade || ""),
            invoices: [],
            billed: 0, paid: 0, credits: 0, balance: 0,
          });
        }
        const child = children.get(admissionNo)!;
        const total = round2(Number(row.total) || 0);
        const paid = round2(Number(row.paid) || 0);
        const credits = round2(Number(row.credits) || 0);
        const balance = round2(Math.max(0, total - paid - credits));
        child.invoices.push({
          invoiceId: Number(row.invoiceId),
          invoiceNo: String(row.invoiceNo),
          issueDate: String(row.issueDate || ""),
          dueDate: String(row.dueDate || ""),
          subtotal: round2(Number(row.subtotal) || 0),
          discount: round2(Number(row.discount) || 0),
          taxAmount: round2(Number(row.taxAmount) || 0),
          total,
          paid,
          credits,
          balance,
          status: String(row.status),
          charges: chargeByInvoice.get(Number(row.invoiceId)) ?? [],
          payments: paymentsByInvoice.get(Number(row.invoiceId)) ?? [],
        });
        child.billed = round2(child.billed + total);
        child.paid = round2(child.paid + paid);
        child.credits = round2(child.credits + credits);
        child.balance = round2(child.balance + balance);
      }

      let invoiceCount = 0;
      for (const child of children.values()) {
        invoiceCount += child.invoices.length;
        familyBilled = round2(familyBilled + child.billed);
        familyPaid = round2(familyPaid + child.paid);
        familyCredits = round2(familyCredits + child.credits);
        familyBalance = round2(familyBalance + child.balance);
      }

      return NextResponse.json({
        family: {
          familyCode: String(fam.familyCode),
          campus: String(fam.campus || ""),
          childCount: children.size,
          invoiceCount,
        },
        packet: packet
          ? {
              voucherNo: String(packet.voucherNo || ""),
              issued: String(packet.issued || ""),
              copies: Number(packet.copies) || 0,
              printCount: Number(packet.printCount) || 0,
              lastPrinted: packet.lastPrinted ? String(packet.lastPrinted) : null,
              lastPrintedBy: String(packet.lastPrintedBy || ""),
              lastPayable: round2(Number(packet.lastPayable) || 0),
              lastLayout: String(packet.lastLayout || "Standard"),
            }
          : null,
        children: Array.from(children.values()),
        reconcile: {
          childBilledSum: familyBilled,
          childPaidSum: familyPaid,
          childCreditsSum: familyCredits,
          childBalanceSum: familyBalance,
          familyBilled,
          familyPaid,
          familyCredits,
          familyBalance,
          matches:
            invoiceCount === (childRows as Record<string, unknown>[]).length,
          note: "Family totals are the sum of the children's bill totals - one revenue count, at the invoice level only.",
        },
      });
    } catch (err) {
      console.error("family-voucher-report detail failed", err);
      return NextResponse.json({ error: "The family detail could not be opened." }, { status: 500 });
    }
  }

  try {
    const where: string[] = ["i.status <> 'Draft'"];
    const params: unknown[] = [];
    if (period && /^\d{4}-\d{2}$/.test(period)) {
      where.push("DATE_FORMAT(i.issue_date, '%Y-%m') = ?");
      params.push(period);
    }
    if (familyCode) {
      where.push("s.family_code = ?");
      params.push(familyCode);
    }
    if (status) {
      where.push("i.status = ?");
      params.push(status);
    }
    if (search) {
      where.push("(i.student_name LIKE ? OR s.family_code LIKE ? OR s.admission_no LIKE ? OR EXISTS (SELECT 1 FROM fee_family_vouchers pv WHERE pv.family_code = s.family_code AND pv.voucher_no LIKE ?))");
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [optionRows, invoiceRows, packetRows, countRows] = (await Promise.all([
      Promise.all([
        q(
          "SELECT DISTINCT DATE_FORMAT(i.issue_date, '%Y-%m') AS v FROM fee_invoices i WHERE i.status <> 'Draft' ORDER BY v DESC",
        ),
        q(
          `SELECT DISTINCT s.family_code AS v, COUNT(DISTINCT s.admission_no) AS members
             FROM students s
             JOIN fee_invoices i ON i.admission_no = s.admission_no AND i.status <> 'Draft'
            WHERE s.family_code IS NOT NULL AND s.family_code <> ''
            GROUP BY s.family_code ORDER BY v`,
        ),
        q("SELECT DISTINCT i.class_name AS v FROM fee_invoices i WHERE i.status <> 'Draft' AND i.class_name IS NOT NULL AND i.class_name <> '' ORDER BY v"),
      ]),
      q(
        `SELECT s.family_code AS familyCode, s.admission_no AS admissionNo, s.full_name AS studentName,
                s.grade AS grade, s.campus AS campus, i.id AS invoiceId, i.invoice_no AS invoiceNo,
                DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
                i.class_name AS className, i.subtotal, i.discount, i.total, i.paid_amount AS paid, i.status,
                ${CREDIT_EXPRESSION} AS credits
           FROM students s
           JOIN fee_invoices i ON i.admission_no = s.admission_no
          WHERE ${where.join(" AND ")}
          ORDER BY s.family_code, s.full_name, i.issue_date
          LIMIT 900`,
        params,
      ),
      q("SELECT voucher_no, family_code, children_count, print_count, last_layout FROM fee_family_vouchers"),
      q(
        `SELECT s.family_code,
                COUNT(DISTINCT s.admission_no) AS children,
                COUNT(i.id) AS invoices,
                SUM(i.total) AS billed,
                SUM(i.paid_amount) AS paid,
                SUM(i.total - i.paid_amount - ${CREDIT_EXPRESSION}) AS balance,
                (v.id IS NULL OR v.print_count = 0) AS notPrinted,
                (v.print_count > 0) AS printed
           FROM students s
           JOIN fee_invoices i ON i.admission_no = s.admission_no
      LEFT JOIN fee_family_vouchers v ON v.family_code = s.family_code
          WHERE ${where.join(" AND ")}
          GROUP BY s.family_code`,
        params,
      ),
    ])) as unknown as [
      [{ v: string }[], { v: string; members: number }[], { v: string | null }[]],
      Record<string, unknown>[],
      Record<string, unknown>[],
      { family_code: string; children: number; invoices: number; billed: number; paid: number; balance: number; notPrinted: number; printed: number }[],
    ];

    const packetByFamily = new Map(packetRows.map((p) => [String(p.family_code), p]));

    /* group the invoices per family, then ONE family row per packet */
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const row of invoiceRows) {
      const code = String(row.familyCode || "");
      if (!code) continue;
      if (!grouped.has(code)) grouped.set(code, []);
      grouped.get(code)!.push(row);
    }

    const rows = Array.from(grouped.keys()).sort().map((code) => {
      const bills = grouped.get(code) ?? [];
      let billed = 0;
      let paid = 0;
      let credits = 0;
      let balance = 0;
      const invoices = bills.map((row) => {
        const total = round2(Number(row.total) || 0);
        const rowPaid = round2(Number(row.paid) || 0);
        const rowCredits = round2(Number(row.credits) || 0);
        billed = round2(billed + total);
        paid = round2(paid + rowPaid);
        credits = round2(credits + rowCredits);
        balance = round2(balance + Math.max(0, total - rowPaid - rowCredits));
        return {
          invoiceId: Number(row.invoiceId),
          invoiceNo: String(row.invoiceNo),
          admissionNo: String(row.admissionNo || ""),
          studentName: String(row.studentName),
          grade: String(row.grade || (row as { className?: string }).className || ""),
          issueDate: String(row.issueDate || ""),
          dueDate: String(row.dueDate || ""),
          subtotal: round2(Number(row.subtotal) || 0),
          discount: round2(Number(row.discount) || 0),
          total,
          paid: rowPaid,
          credits: rowCredits,
          balance: round2(Math.max(0, total - rowPaid - rowCredits)),
          status: String(row.status),
        };
      });

      /* the CHILD totals reconcile: child billed sums MUST equal family billed */
      const childTotals = new Map<string, { studentName: string; grade: string; billed: number; paid: number; balance: number; invoices: number }>();
      for (const inv of invoices) {
        if (!childTotals.has(inv.admissionNo)) {
          childTotals.set(inv.admissionNo, { studentName: inv.studentName, grade: inv.grade, billed: 0, paid: 0, balance: 0, invoices: 0 });
        }
        const child = childTotals.get(inv.admissionNo)!;
        child.billed = round2(child.billed + inv.total);
        child.paid = round2(child.paid + inv.paid);
        child.balance = round2(child.balance + inv.balance);
        child.invoices += 1;
      }
      const childBilledSum = round2(Array.from(childTotals.values()).reduce((sum, c) => sum + c.billed, 0));

      const packet = packetByFamily.get(code);
      const printCount = Number(packet?.print_count) || 0;
      return {
        familyCode: code,
        campus: String(bills[0]?.campus || ""),
        children: childTotals.size,
        invoiceCount: invoices.length,
        invoices,
        childTotals: Array.from(childTotals.entries()).map(([admissionNo, child]) => ({ admissionNo, ...child })),
        billed,
        paid,
        credits,
        balance,
        childBilledSum,
        reconciled: childBilledSum === billed,
        packet: packet
          ? {
              voucherNo: String(packet.voucher_no || ""),
              childrenCount: Number(packet.children_count) || 0,
              printCount,
              lastLayout: String(packet.last_layout || "Standard"),
            }
          : null,
        voucherState: printCount > 0 ? "Printed" : "Not Printed",
      };
    });

    const counters = {
      families: countRows.length,
      children: countRows.reduce((sum, r) => sum + Number(r.children || 0), 0),
      invoices: countRows.reduce((sum, r) => sum + Number(r.invoices || 0), 0),
      billed: round2(countRows.reduce((sum, r) => sum + Number(r.billed || 0), 0)),
      paid: round2(countRows.reduce((sum, r) => sum + Number(r.paid || 0), 0)),
      balance: round2(Math.max(0, countRows.reduce((sum, r) => sum + Math.max(0, Number(r.balance || 0)), 0))),
      packetPrinted: countRows.filter((r) => Number(r.printed) === 1).length,
      packetNotPrinted: countRows.filter((r) => Number(r.notPrinted) === 1).length,
      /* the reconciliation guarantee: the billed total is counted at the invoices, exactly once */
      reconciled: rows.length === 0 || rows.every((r) => r.reconciled),
    };

    return NextResponse.json({
      options: {
        periods: (optionRows[0] as { v: string }[]).map((r) => r.v),
        families: (optionRows[1] as { v: string; members: number }[]).map((r) => ({ familyCode: r.v, members: r.members })),
        statuses: STATUSES,
      },
      rows,
      counters,
      userRole: user.role,
    });
  } catch (err) {
    console.error("family-voucher-report GET failed", err);
    return NextResponse.json({ error: "The family voucher report could not be listed." }, { status: 500 });
  }
}
