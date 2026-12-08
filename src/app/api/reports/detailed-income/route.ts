import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { round2, text } from "@/lib/fee-rules";
import { reportCsvCell, schoolReportDates } from "@/lib/report-format";
import {
  loadIncomeLines, loadIncomeReceipt, UNALLOCATED_HEAD,
  type IncomeFilters,
} from "@/lib/report-income";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const exportCsv = params.get("export") === "1";
  if (exportCsv && user.role !== "admin") {
    return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
  }
  const campus = text(params.get("campus"), 100);

  try {
    if (params.has("detail")) {
      const detailId = Number(params.get("detail"));
      if (!Number.isSafeInteger(detailId) || detailId < 1) {
        return NextResponse.json({ error: "Choose a valid payment." }, { status: 400 });
      }
      const detail = await loadIncomeReceipt(detailId, campus);
      return detail ? NextResponse.json(detail) : NextResponse.json({ error: "This posted payment is no longer available." }, { status: 404 });
    }

    const dates = schoolReportDates(params.get("fromDate"), params.get("toDate"));
    if (!dates) return NextResponse.json({ error: "Choose a valid date range with the start date on or before the end date." }, { status: 400 });
    const basis = params.get("basis") === "accrual" ? "accrual" : "cash";
    const filters: IncomeFilters = {
      ...dates, campus, basis, head: text(params.get("head"), 120),
      account: basis === "cash" ? text(params.get("account"), 120) : "",
      method: basis === "cash" ? text(params.get("method"), 40) : "",
    };
    const lines = await loadIncomeLines(filters);
    const total = round2(lines.reduce((sum, line) => sum + line.amount, 0));
    if (exportCsv) {
      const header = "Date,Payer,Class,Campus,Method,Account,Receipt,Reference,Invoice,Fee head,Allocation,Amount (PKR)";
      const body = lines.map((line) => [
        line.date, line.payer, line.className, line.campus, line.method, line.account, line.receiptNo,
        line.reference, line.invoiceNo, line.feeType, line.allocation,
      ].map(reportCsvCell).concat(line.amount.toFixed(2)).join(","));
      return new NextResponse([header, ...body, ""].join("\r\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="detailed-income-report.csv"' },
      });
    }

    const [campuses, methods, heads, accounts] = await Promise.all([
      query<{ name: string }>("SELECT name FROM campuses WHERE status = 'Active' UNION SELECT campus FROM fee_invoices WHERE campus <> '' ORDER BY name"),
      query<{ name: string }>("SELECT DISTINCT method AS name FROM fee_payments WHERE status = 'Posted' AND method <> 'Advance' ORDER BY name"),
      query<{ name: string }>(`SELECT fee_type AS name FROM fee_invoice_items
        WHERE refundable = 0 AND fee_type NOT LIKE '%Deposit%' AND fee_type NOT LIKE '%Loan%'
        UNION SELECT fee_type FROM fee_payment_allocations
        WHERE ? = 'cash' AND fee_type <> '' AND fee_type NOT LIKE '%Deposit%' AND fee_type NOT LIKE '%Loan%'
        ORDER BY name`, [basis]),
      query<{ name: string }>(`SELECT DISTINCT COALESCE(NULLIF(d.receiving_account, ''), NULLIF(c.payment_account, ''), p.method) AS name
          FROM fee_payments p LEFT JOIN fee_direct_payments d ON d.payment_no = p.reference
          LEFT JOIN fee_custom_payments c ON c.payment_no = p.reference
         WHERE p.status = 'Posted' AND p.method <> 'Advance' ORDER BY name`),
    ]);
    return NextResponse.json({
      filters, basis, ...dates, lines, total, count: lines.length,
      payerCount: new Set(lines.map((line) => line.payerKey)).size,
      receiptCount: new Set(lines.flatMap((line) => line.id ? [line.receiptNo || `payment-${line.id}`] : [])).size,
      options: {
        campuses: campuses.map(({ name }) => name), methods: methods.map(({ name }) => name),
        heads: heads.map(({ name }) => name).concat(basis === "cash" ? [UNALLOCATED_HEAD] : []),
        accounts: accounts.map(({ name }) => name),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("detailed income report failed", err);
    return NextResponse.json({ error: "The detailed income report could not be generated." }, { status: 500 });
  }
}
