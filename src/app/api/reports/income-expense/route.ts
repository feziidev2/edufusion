import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { loadIncomeLines } from "@/lib/report-income";
import { schoolReportDates } from "@/lib/report-format";

/**
 * Reporting Area > Income and Expense Report (PRD).
 *
 *   "Date range/campus/account aur cash or accrual basis select >
 *    income/expense categories aur surplus/deficit. Cash basis
 *    collections/payments use kare; accrual posted income/expense use
 *    kare. Refundable deposits/loans ko operating income na count
 *    karein."
 *
 * Contract:
 *  - Cash basis: income = posted fee collections in the range; expense
 *    = expense payments recorded in the range.
 *  - Accrual basis: income = issued invoice totals in the range;
 *    expense = posted/approved expenses dated in the range.
 *  - Refundable deposits and loans are never counted as operating
 *    income (filtered out by fee head name / refundable flag).
 *  - Export is restricted to admin.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const dates = schoolReportDates(url.searchParams.get("fromDate"), url.searchParams.get("toDate"));
  if (!dates) return NextResponse.json({ error: "Choose a valid report date range." }, { status: 400 });
  const { fromDate, toDate } = dates;
  const campus = text(url.searchParams.get("campus"), 100);
  const account = text(url.searchParams.get("account"), 120);
  const basis = text(url.searchParams.get("basis"), 10) === "accrual" ? "accrual" : "cash";
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const incomeLines = await loadIncomeLines({ fromDate, toDate, campus, account, basis, method: "", head: "" });
    const incomeByHead = new Map<string, number>();
    for (const line of incomeLines) incomeByHead.set(line.feeType, round2((incomeByHead.get(line.feeType) ?? 0) + line.amount));
    const incomeRows = Array.from(incomeByHead, ([head, amount]) => ({ head, amount })).sort((a, b) => b.amount - a.amount);
    const totalIncome = round2(incomeRows.reduce((sum, row) => sum + row.amount, 0));

    /* --------------------------- expense --------------------------- */
    let expenseRows: Record<string, unknown>[] = [];
    let totalExpense = 0;
    if (basis === "cash") {
      const where: string[] = ["el.entry_type = 'Post'", "DATE(el.created_at) >= ?", "DATE(el.created_at) <= ?"];
      const params: unknown[] = [fromDate, toDate];
      if (account) { where.push("ea.name = ?"); params.push(account); }
      const rows = (await q(
        `SELECT ec.name AS head, COALESCE(SUM(el.amount), 0) AS amount
           FROM expense_ledger_entries el
           JOIN expense_categories ec ON ec.id = el.category_id
           LEFT JOIN expense_accounts ea ON ea.id = el.account_id
          WHERE ${where.join(" AND ")}
          GROUP BY ec.name
          ORDER BY amount DESC`,
        params,
      )) as Record<string, unknown>[];
      expenseRows = rows as Record<string, unknown>[];
    } else {
      const where: string[] = ["e.status IN ('Approved','Posted')", "e.expense_date >= ?", "e.expense_date <= ?"];
      const params: unknown[] = [fromDate, toDate];
      if (campus) { where.push("e.campus = ?"); params.push(campus); }
      if (account) { where.push("ea.name = ?"); params.push(account); }
      const rows = (await q(
        `SELECT ec.name AS head, COALESCE(SUM(e.amount), 0) AS amount
           FROM expenses e
           JOIN expense_categories ec ON ec.id = e.category_id
           LEFT JOIN expense_accounts ea ON ea.id = e.account_id
          WHERE ${where.join(" AND ")}
          GROUP BY ec.name
          ORDER BY amount DESC`,
        params,
      )) as Record<string, unknown>[];
      expenseRows = rows as Record<string, unknown>[];
    }
    for (const r of expenseRows) totalExpense = round2(totalExpense + Number(r.amount));

    const surplus = round2(totalIncome - totalExpense);

    /* --------------------------- export (restricted) --------------------------- */
    if (exportCsv) {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
      }
      const lines: string[] = [];
      lines.push("Income and Expense Report");
      lines.push(`Basis,${basis}`);
      lines.push(`From,${fromDate}`);
      lines.push(`To,${toDate}`);
      lines.push("");
      lines.push("INCOME");
      lines.push("Category,Amount");
      for (const r of incomeRows) lines.push(`${r.head},${Number(r.amount).toFixed(2)}`);
      lines.push(`Total Income,${totalIncome.toFixed(2)}`);
      lines.push("");
      lines.push("EXPENSE");
      lines.push("Category,Amount");
      for (const r of expenseRows) lines.push(`${r.head},${Number(r.amount).toFixed(2)}`);
      lines.push(`Total Expense,${totalExpense.toFixed(2)}`);
      lines.push("");
      lines.push(`Surplus/(Deficit),${surplus.toFixed(2)}`);
      const csv = lines.join("\n") + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="income-expense-report.csv"`,
        },
      });
    }

    /* --------------------------- options --------------------------- */
    const campuses = (await q("SELECT DISTINCT campus FROM fee_invoices ORDER BY campus")) as Record<string, unknown>[];
    const accounts = (await q("SELECT id, name, account_type FROM expense_accounts WHERE is_active = 1 ORDER BY name")) as Record<string, unknown>[];

    return NextResponse.json({
      dateBasis: basis === "cash" ? "Cash basis: posted fee collections and expense payments recorded in the range." : "Accrual basis: issued invoice totals and posted/approved expenses dated in the range.",
      basis,
      fromDate,
      toDate,
      filters: { campus, account, basis },
      options: {
        campuses: (campuses as { campus: string }[]).map((c) => c.campus),
        accounts: (accounts as { id: number; name: string; account_type: string }[]).map((a) => ({ id: Number(a.id), name: String(a.name), accountType: String(a.account_type) })),
      },
      income: incomeRows.map((r) => ({ head: String(r.head), amount: round2(Number(r.amount) || 0) })),
      expense: expenseRows.map((r) => ({ head: String(r.head), amount: round2(Number(r.amount) || 0) })),
      totals: { income: totalIncome, expense: totalExpense, surplus },
      userRole: user.role,
    });
  } catch (err) {
    console.error("income expense report failed", err);
    return NextResponse.json({ error: "The income and expense report could not be generated." }, { status: 500 });
  }
}
