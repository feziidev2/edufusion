import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { reportCsvCell, schoolReportDates } from "@/lib/report-format";

const STATUSES = ["Draft", "Submitted", "Approved", "Rejected", "Posted", "Reversed"];
const EXPENSE_FIELDS = `SELECT e.id, e.expense_no AS expenseNo, DATE_FORMAT(e.expense_date, '%Y-%m-%d') AS expenseDate,
       e.campus, c.name AS categoryName, c.code AS categoryCode, e.vendor, e.description, e.amount,
       a.name AS accountName, a.account_type AS accountType, e.method, e.reference,
       e.attachment_name AS attachmentName, e.attachment_url AS attachmentUrl, e.status,
       e.approved_by AS approvedBy, DATE_FORMAT(e.approved_at, '%Y-%m-%d %H:%i') AS approvedAt,
       e.rejection_reason AS rejectionReason, e.posted_by AS postedBy,
       DATE_FORMAT(e.posted_at, '%Y-%m-%d %H:%i') AS postedAt, e.reversed_by AS reversedBy,
       DATE_FORMAT(e.reversed_at, '%Y-%m-%d %H:%i') AS reversedAt, e.reversal_note AS reversalNote,
       e.over_budget_flag AS overBudgetFlag, e.adjustment_of AS adjustmentOf,
       e.created_by AS createdBy, DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i') AS createdAt,
       EXISTS(SELECT 1 FROM expense_ledger_entries l WHERE l.expense_id = e.id AND l.entry_type = 'Post') AS hasPost,
       EXISTS(SELECT 1 FROM expense_ledger_entries l WHERE l.expense_id = e.id AND l.entry_type = 'Reversal') AS hasReversal
  FROM expenses e JOIN expense_categories c ON c.id = e.category_id JOIN expense_accounts a ON a.id = e.account_id`;

function attachmentLink(value: string) {
  const localOrigin = "https://expense-report.invalid";
  if (!value || value.includes("\\")) return "";
  try {
    const url = new URL(value, localOrigin);
    if (value.startsWith("/") && !value.startsWith("//") && url.origin === localOrigin) return value;
    if (/^https?:\/\//i.test(value) && !url.username && !url.password) return url.href;
  } catch {
    return "";
  }
  return "";
}

function expenseRow(row: Record<string, unknown>) {
  const string = (field: string) => String(row[field] ?? "");
  const status = string("status");
  const hasPost = Number(row.hasPost) === 1;
  const paid = status === "Posted" && hasPost && !Number(row.hasReversal);
  const unpaid = status === "Approved" && !hasPost;
  const amount = round2(Number(row.amount) || 0);
  return {
    id: Number(row.id), expenseNo: string("expenseNo"), expenseDate: string("expenseDate"), campus: string("campus"),
    categoryName: string("categoryName"), categoryCode: string("categoryCode"), vendor: string("vendor"),
    description: string("description"), amount, accountName: string("accountName"), accountType: string("accountType"),
    method: string("method"), reference: string("reference"), attachmentName: string("attachmentName"),
    attachmentUrl: attachmentLink(string("attachmentUrl")), status, approvedBy: string("approvedBy"),
    approvedAt: string("approvedAt"), rejectionReason: string("rejectionReason"), postedBy: string("postedBy"),
    postedAt: string("postedAt"), reversedBy: string("reversedBy"), reversedAt: string("reversedAt"),
    reversalNote: string("reversalNote"), overBudgetFlag: Number(row.overBudgetFlag) === 1,
    adjustmentOf: row.adjustmentOf ? Number(row.adjustmentOf) : null,
    createdBy: string("createdBy"), createdAt: string("createdAt"),
    paid, unpaid, includedAmount: paid || unpaid ? amount : 0,
  };
}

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
        return NextResponse.json({ error: "Choose a valid expense." }, { status: 400 });
      }
      const records = await query<Record<string, unknown>>(
        `${EXPENSE_FIELDS} WHERE e.id = ? ${campus ? "AND e.campus = ?" : ""}`,
        [detailId, ...(campus ? [campus] : [])],
      );
      if (!records.length) return NextResponse.json({ error: "That expense is no longer available." }, { status: 404 });
      const ledger = await query<{ entryType: string; amount: string; note: string; createdBy: string; createdAt: string }>(
        `SELECT entry_type AS entryType, amount, note, created_by AS createdBy,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM expense_ledger_entries WHERE expense_id = ? ORDER BY id`,
        [detailId],
      );
      return NextResponse.json({ expense: expenseRow(records[0]), ledger: ledger.map((entry) => ({ ...entry, amount: Number(entry.amount) })) });
    }

    const dates = schoolReportDates(params.get("fromDate"), params.get("toDate"));
    if (!dates) return NextResponse.json({ error: "Choose a valid date range with the start date on or before the end date." }, { status: 400 });
    const filters = {
      ...dates, campus, category: text(params.get("category"), 80), payee: text(params.get("payee"), 120),
      account: text(params.get("account"), 80), status: text(params.get("status"), 20),
    };
    if (filters.status && !STATUSES.includes(filters.status)) {
      return NextResponse.json({ error: "Choose a valid expense status." }, { status: 400 });
    }
    const criteria = [
      ["c.name", filters.category], ["e.vendor", filters.payee], ["a.name", filters.account],
      ["e.status", filters.status], ["e.campus", filters.campus],
    ].filter(([, value]) => value);
    const where = ["e.expense_date BETWEEN ? AND ?", ...criteria.map(([column]) => `${column} = ?`)];
    const values = [dates.fromDate, dates.toDate, ...criteria.map(([, value]) => value)];
    const records = await query<Record<string, unknown>>(`${EXPENSE_FIELDS} WHERE ${where.join(" AND ")} ORDER BY e.expense_date DESC, e.id DESC`, values);
    const rows = records.map(expenseRow);
    if (exportCsv) {
      const header = "Expense No,Date,Campus,Category,Payee,Description,Amount,Account,Method,Reference,Attachment,Status,Approved By,Posted At,Payment State,Included Total (PKR)";
      const body = rows.map((row) => [
        ...[row.expenseNo, row.expenseDate, row.campus, row.categoryName, row.vendor, row.description].map(reportCsvCell),
        row.amount.toFixed(2),
        ...[row.accountName, row.method, row.reference, row.attachmentName, row.status, row.approvedBy, row.postedAt,
          row.paid ? "Paid" : row.unpaid ? "Unpaid" : "Excluded"].map(reportCsvCell),
        row.includedAmount.toFixed(2),
      ].join(","));
      return new NextResponse([header, ...body, ""].join("\r\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="detailed-expense-report.csv"' },
      });
    }

    const [categories, accounts, vendors, campuses] = await Promise.all([
      query<{ name: string }>("SELECT name FROM expense_categories ORDER BY name"),
      query<{ name: string }>("SELECT a.name FROM expense_accounts a WHERE a.is_active = 1 OR EXISTS(SELECT 1 FROM expenses e WHERE e.account_id = a.id) ORDER BY a.name"),
      query<{ name: string }>("SELECT DISTINCT vendor AS name FROM expenses WHERE vendor <> '' ORDER BY name"),
      query<{ name: string }>("SELECT name FROM campuses WHERE status = 'Active' UNION SELECT campus FROM expenses WHERE campus <> '' ORDER BY name"),
    ]);
    const names = (items: { name: string }[]) => items.map(({ name }) => name);
    const total = (selected: typeof rows) => round2(selected.reduce((sum, row) => sum + row.amount, 0));
    return NextResponse.json({
      filters, rows, userRole: user.role,
      options: { categories: names(categories), accounts: names(accounts), vendors: names(vendors), campuses: names(campuses), statuses: STATUSES },
      totals: {
        count: rows.length, amount: total(rows.filter((row) => row.paid || row.unpaid)),
        paid: total(rows.filter((row) => row.paid)), unpaid: total(rows.filter((row) => row.unpaid)),
        approved: rows.filter((row) => row.status === "Approved").length,
        posted: rows.filter((row) => row.status === "Posted").length,
        rejected: rows.filter((row) => row.status === "Rejected").length,
        reversed: rows.filter((row) => row.status === "Reversed").length,
      },
    });
  } catch (err) {
    console.error("detailed expense report failed", err);
    return NextResponse.json({ error: "The detailed expense report could not be generated." }, { status: 500 });
  }
}
