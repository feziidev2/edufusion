import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { round2, text } from "@/lib/fee-rules";

type Movement = "Billed" | "Credit adjustments" | "Debit adjustments" | "Applied to dues" | "Refunds" | "Reversals";

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function csvText(value: string) {
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const exportCsv = params.get("export") === "1";
  if (exportCsv && user.role !== "admin") {
    return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
  }

  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
  const requestedFrom = params.get("fromDate") || "";
  const requestedTo = params.get("toDate") || "";
  const period = params.get("period") || (requestedFrom || requestedTo ? "" : today.slice(0, 7));
  const campus = text(params.get("campus"), 100);
  let from = requestedFrom || today.slice(0, 7) + "-01";
  let to = requestedTo || today;
  if (period) {
    from = period + "-01";
    if (!validDate(from)) return NextResponse.json({ error: "Choose a valid reporting month." }, { status: 400 });
    const end = new Date(from);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    to = end.toISOString().slice(0, 10);
  }
  if (!validDate(from) || !validDate(to) || from > to) {
    return NextResponse.json({ error: "Choose a valid report date range." }, { status: 400 });
  }

  try {
    const invoiceCampus = campus ? "AND i.campus = ?" : "";
    const advanceCampus = campus ? "AND a.campus = ?" : "";
    const scope = campus ? [campus] : [];
    const [rows] = await db.query<RowDataPacket[]>(
      `WITH report_dates AS (
         SELECT CAST(? AS DATE) AS from_day, CAST(? AS DATE) AS to_day
       ), invoices AS (
         SELECT i.id, i.issue_date, i.total, i.discount, i.status, i.voided_at
           FROM fee_invoices i CROSS JOIN report_dates d
          WHERE (i.issue_date <= d.to_day OR EXISTS (
            SELECT 1 FROM fee_payments p WHERE p.invoice_id = i.id AND DATE(p.received_at) <= d.to_day
          )) ${invoiceCampus}
       ), payments AS (
         SELECT p.amount, p.method, DATE(p.received_at) AS received_day,
                i.issue_date, i.status AS invoice_status, p.status,
                DATE(COALESCE(direct.reversed_at, custom.reversed_at)) AS reversal_day
           FROM fee_payments p JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN fee_direct_payments direct ON direct.payment_no = p.reference AND p.status IN ('Refunded', 'Reversed')
           LEFT JOIN fee_custom_payments custom ON custom.payment_no = p.reference AND p.status IN ('Refunded', 'Reversed')
          WHERE p.status IN ('Posted', 'Refunded', 'Reversed')
       ), recorded_payments AS (
         SELECT * FROM payments WHERE status = 'Posted' OR reversal_day IS NOT NULL
       ), movements AS (
         SELECT 'Billed' AS item, issue_date AS event_day, total + discount AS amount
           FROM invoices WHERE status <> 'Draft'
         UNION ALL
         SELECT 'Credit adjustments', issue_date, -discount FROM invoices WHERE status <> 'Draft'
         UNION ALL
         SELECT 'Credit adjustments', GREATEST(issue_date, COALESCE(DATE(voided_at), issue_date)), -total
           FROM invoices WHERE status = 'Voided'
         UNION ALL
         SELECT IF(a.type = 'Debit Adjustment', 'Debit adjustments', 'Credit adjustments'),
                GREATEST(i.issue_date, DATE(a.applied_at)),
                IF(a.type = 'Debit Adjustment', a.amount, -a.amount)
           FROM fee_adjustments a JOIN invoices i ON i.id = a.invoice_id
          WHERE a.status = 'Applied' AND i.status <> 'Draft'
            AND a.type IN ('Credit Adjustment', 'Debit Adjustment')
            AND (i.status <> 'Voided' OR DATE(a.applied_at) < DATE(i.voided_at))
         UNION ALL
         SELECT IF(a.type = 'Debit Adjustment', 'Credit adjustments', 'Debit adjustments'),
                DATE(i.voided_at), IF(a.type = 'Debit Adjustment', -a.amount, a.amount)
           FROM fee_adjustments a JOIN invoices i ON i.id = a.invoice_id
          WHERE a.status = 'Applied' AND i.status = 'Voided'
            AND a.type IN ('Credit Adjustment', 'Debit Adjustment')
            AND DATE(a.applied_at) < DATE(i.voided_at)
         UNION ALL
         SELECT 'Applied to dues', GREATEST(issue_date, received_day), -amount
           FROM recorded_payments WHERE invoice_status <> 'Draft'
         UNION ALL
         SELECT IF(status = 'Refunded', 'Refunds', 'Reversals'), GREATEST(issue_date, received_day, reversal_day), amount
           FROM recorded_payments WHERE reversal_day IS NOT NULL AND invoice_status <> 'Draft'
         UNION ALL
         SELECT 'Refunds', GREATEST(i.issue_date, DATE(r.paid_at)), r.amount
           FROM fee_refunds r JOIN invoices i ON i.id = r.invoice_id
          WHERE r.status = 'Paid' AND i.status <> 'Draft'
       ), advance_refunds AS (
         SELECT DATE(l.created_at) AS refund_day, l.debit AS amount
           FROM fee_ledger_entries l JOIN fee_advances a ON l.txn_ref = COALESCE(a.advance_no, CONCAT('ADV-', a.id))
          WHERE l.txn_type = 'Advance Refund' AND l.account_code = 'Advance Liability' ${advanceCampus}
         UNION ALL
         SELECT DATE(l.posted_at), l.amount
           FROM fee_settlement_lines l JOIN fee_advances a ON a.id = l.target_advance_id
          WHERE l.line_type = 'Refund' AND l.posted_at IS NOT NULL ${advanceCampus}
         UNION ALL
         SELECT DATE(p.reversed_at), p.amount - p.applied_amount
           FROM fee_direct_payments p JOIN fee_advances a ON a.id = p.advance_id
          WHERE p.status = 'Refunded' ${advanceCampus}
       )
       SELECT 'dues' AS section, item,
              SUM(CASE WHEN event_day < d.from_day THEN amount ELSE 0 END) AS opening,
              SUM(CASE WHEN event_day >= d.from_day THEN amount ELSE 0 END) AS amount,
              SUM(amount) AS closing
         FROM movements CROSS JOIN report_dates d WHERE event_day <= d.to_day GROUP BY item
       UNION ALL
       SELECT 'receipts', p.method, 0, SUM(p.amount), 0
         FROM recorded_payments p CROSS JOIN report_dates d
        WHERE p.received_day BETWEEN d.from_day AND d.to_day AND p.method <> 'Advance'
        GROUP BY p.method
       UNION ALL
       SELECT 'advances', 'received', 0, COALESCE(SUM(a.amount), 0), 0
         FROM fee_advances a CROSS JOIN report_dates d
        WHERE (a.status IN ('Active', 'Refunded') OR (a.status = 'Reversed' AND a.reversed_at IS NOT NULL))
          AND DATE(COALESCE(a.posted_at, a.received_at)) BETWEEN d.from_day AND d.to_day ${advanceCampus}
       UNION ALL
       SELECT 'advances', 'refunded', 0, COALESCE(SUM(r.amount), 0), 0
         FROM advance_refunds r CROSS JOIN report_dates d WHERE r.refund_day BETWEEN d.from_day AND d.to_day`,
      [from, to, ...scope, ...scope, ...scope, ...scope, ...scope],
    );

    const dues = rows.filter((row) => row.section === "dues");
    const amount = (item: Movement) => Number(dues.find((row) => row.item === item)?.amount ?? 0);
    const billed = amount("Billed");
    const creditAdjustments = -amount("Credit adjustments");
    const debitAdjustments = amount("Debit adjustments");
    const applied = -amount("Applied to dues");
    const refunds = amount("Refunds");
    const reversals = amount("Reversals");
    const openingDues = round2(dues.reduce((sum, row) => sum + Number(row.opening), 0));
    const closingDues = round2(dues.reduce((sum, row) => sum + Number(row.closing), 0));
    const reconciled = round2(openingDues + billed - creditAdjustments + debitAdjustments - applied + refunds + reversals);
    const reconciliationOk = reconciled === closingDues;
    const cashBank = rows.filter((row) => row.section === "receipts").map((row) => ({
      method: String(row.item),
      amount: Number(row.amount),
    })).sort((a, b) => b.amount - a.amount || a.method.localeCompare(b.method));
    const collected = round2(cashBank.reduce((sum, row) => sum + row.amount, 0));
    const advances = Number(rows.find((row) => row.section === "advances" && row.item === "received")?.amount ?? 0);
    const advancesRefunded = Number(rows.find((row) => row.section === "advances" && row.item === "refunded")?.amount ?? 0);

    if (exportCsv) {
      const csv = [
        "Accounts Summary Report", `Period,${from} to ${to}`, `Campus,${csvText(campus || "All")}`, "",
        "Item,Amount (PKR)", `Opening dues,${openingDues.toFixed(2)}`, `Billed,${billed.toFixed(2)}`,
        `Credit adjustments,${creditAdjustments.toFixed(2)}`, `Debit adjustments,${debitAdjustments.toFixed(2)}`,
        `Applied to dues,${applied.toFixed(2)}`, `Refunds,${refunds.toFixed(2)}`, `Reversals,${reversals.toFixed(2)}`,
        `Closing dues,${closingDues.toFixed(2)}`, `Reconciled closing,${reconciled.toFixed(2)}`, "",
        "Fee collections", "Method,Amount (PKR)",
        ...cashBank.map(({ method, amount }) => `${csvText(method)},${amount.toFixed(2)}`),
        `Total collected,${collected.toFixed(2)}`, "", "Advances",
        `Received,${advances.toFixed(2)}`, `Refunded,${advancesRefunded.toFixed(2)}`, "",
      ].join("\r\n");
      return new NextResponse(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="accounts-summary-report.csv"',
        },
      });
    }

    const [campuses] = await db.query<RowDataPacket[]>(
      `SELECT name AS campus FROM campuses WHERE status = 'Active'
       UNION SELECT campus FROM fee_invoices WHERE campus <> ''
       UNION SELECT campus FROM fee_advances WHERE campus <> ''
       ORDER BY campus`,
    );
    return NextResponse.json({
      dateBasis: "Bills use the invoice issue date. Fee collections use the receipt date. Payments received before a bill is issued reduce dues on the issue date.",
      period: period || `${from} to ${to}`,
      fromDate: from, toDate: to, filters: { campus, period },
      options: { campuses: campuses.map((row) => String(row.campus)) },
      billed, creditAdjustments, debitAdjustments, collected, applied, refunds, reversals,
      openingDues, closingDues, reconciled, reconciliationOk, cashBank, advances, advancesRefunded,
      userRole: user.role,
    });
  } catch (err) {
    console.error("accounts summary report failed", err);
    return NextResponse.json({ error: "The accounts summary report could not be generated." }, { status: 500 });
  }
}
