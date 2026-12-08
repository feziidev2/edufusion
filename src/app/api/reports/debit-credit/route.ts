import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Reporting Area > Debit & Credit Statement (PRD).
 *
 *   "Ledger account/entity aur dates select > opening balance, debit,
 *    credit, running balance aur source transaction > drill-down.
 *    Debit/credit ka matlab selected account type se defined ho;
 *    receipt/outstanding ke loose labels na hon."
 *
 * Contract:
 *  - The entity type defines the meaning of Debit/Credit:
 *      Fee Head        -> Debit = charge raised, Credit = collection
 *                         allocated. Running balance = outstanding dues.
 *      Expense Category-> Debit = expense posted, Credit = reversal.
 *                         Running balance = net expense.
 *  - Opening balance = (debits - credits) before the from-date.
 *  - Every line carries a source transaction reference (invoice no /
 *    expense no) for drill-down.
 *  - Export is restricted to admin.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const entityType = text(url.searchParams.get("entityType"), 20) === "Expense Category" ? "Expense Category" : "Fee Head";
  const entity = text(url.searchParams.get("entity"), 120);
  const fromDate = text(url.searchParams.get("fromDate"), 10) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
  const toDate = text(url.searchParams.get("toDate"), 10) || new Date().toISOString().slice(0, 10);
  const campus = text(url.searchParams.get("campus"), 100);
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    async function getOptions() {
      const [heads, feeCampuses, categories, expenseCampuses] = await Promise.all([
        q("SELECT DISTINCT fee_type AS name FROM fee_invoice_items ORDER BY name"),
        q("SELECT DISTINCT campus AS name FROM fee_invoices ORDER BY name"),
        q("SELECT DISTINCT name FROM expense_categories ORDER BY name"),
        q("SELECT DISTINCT campus AS name FROM expenses ORDER BY name"),
      ]);
      const names = (rows: unknown) => (rows as { name: string | null }[]).flatMap(({ name }) => name ? [name] : []);
      const byType = {
        "Fee Head": { entities: names(heads), campuses: names(feeCampuses) },
        "Expense Category": { entities: names(categories), campuses: names(expenseCampuses) },
      };
      return { entityTypes: Object.keys(byType), ...byType[entityType], byType };
    }

    if (entityType === "Fee Head") {
      /* opening balance: charges - allocated before fromDate */
      const openCharges = (await q(
        `SELECT COALESCE(SUM(fii.amount), 0) AS c FROM fee_invoice_items fii JOIN fee_invoices fi ON fi.id = fii.invoice_id
          WHERE fi.status <> 'Voided' AND fi.issue_date < ? ${campus ? "AND fi.campus = ?" : ""} ${entity ? "AND fii.fee_type = ?" : ""}`,
        [fromDate, ...(campus ? [campus] : []), ...(entity ? [entity] : [])],
      )) as Record<string, unknown>[];
      const openAlloc = (await q(
        `SELECT COALESCE(SUM(fpa.amount), 0) AS a FROM fee_payment_allocations fpa
           JOIN fee_invoices fi ON fi.id = fpa.invoice_id
          WHERE fpa.created_at < ? ${campus ? "AND fi.campus = ?" : ""} ${entity ? "AND fpa.fee_type = ?" : ""}`,
        [fromDate + " 00:00:00", ...(campus ? [campus] : []), ...(entity ? [entity] : [])],
      )) as Record<string, unknown>[];
      const openingBalance = round2(Number((openCharges as { c: string }[])[0].c) - Number((openAlloc as { a: string }[])[0].a));

      /* lines: charges as debits, allocations as credits */
      const chargeLines = (await q(
        `SELECT DATE_FORMAT(fi.issue_date, '%Y-%m-%d') AS txnDate, fi.invoice_no AS ref, fi.student_name AS party,
                fii.amount AS debit, 0 AS credit, fi.id AS invoiceId
           FROM fee_invoice_items fii JOIN fee_invoices fi ON fi.id = fii.invoice_id
          WHERE fi.status <> 'Voided' AND fi.issue_date >= ? AND fi.issue_date <= ?
            ${campus ? "AND fi.campus = ?" : ""} ${entity ? "AND fii.fee_type = ?" : ""}
          ORDER BY fi.issue_date, fii.id`,
        [fromDate, toDate, ...(campus ? [campus] : []), ...(entity ? [entity] : [])],
      )) as Record<string, unknown>[];
      const allocLines = (await q(
        `SELECT DATE_FORMAT(fpa.created_at, '%Y-%m-%d') AS txnDate, fpa.invoice_no AS ref, fi.student_name AS party,
                0 AS debit, fpa.amount AS credit, fi.id AS invoiceId
           FROM fee_payment_allocations fpa JOIN fee_invoices fi ON fi.id = fpa.invoice_id
          WHERE fpa.created_at >= ? AND fpa.created_at <= ?
            ${campus ? "AND fi.campus = ?" : ""} ${entity ? "AND fpa.fee_type = ?" : ""}
          ORDER BY fpa.created_at, fpa.id`,
        [fromDate + " 00:00:00", toDate + " 23:59:59", ...(campus ? [campus] : []), ...(entity ? [entity] : [])],
      )) as Record<string, unknown>[];

      const lines = [...(chargeLines as Record<string, unknown>[]), ...(allocLines as Record<string, unknown>[])].sort((a, b) =>
        String(a.txnDate).localeCompare(String(b.txnDate)),
      );

      let running = openingBalance;
      const statement = lines.map((l) => {
        const debit = round2(Number(l.debit) || 0);
        const credit = round2(Number(l.credit) || 0);
        running = round2(running + debit - credit);
        return {
          date: String(l.txnDate).slice(0, 10),
          debit,
          credit,
          runningBalance: running,
          source: String(l.ref || ""),
          party: String(l.party || ""),
          invoiceId: l.invoiceId === null ? null : Number(l.invoiceId),
        };
      });

      const totalDebit = round2(statement.reduce((a, l) => a + l.debit, 0));
      const totalCredit = round2(statement.reduce((a, l) => a + l.credit, 0));
      const closingBalance = round2(openingBalance + totalDebit - totalCredit);

      if (exportCsv) {
        if (user.role !== "admin") {
          return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
        }
        const header = "Date,Source,Party,Debit,Credit,Running Balance";
        const body = statement.map((l) => `${l.date},${l.source},"${l.party}",${l.debit.toFixed(2)},${l.credit.toFixed(2)},${l.runningBalance.toFixed(2)}`).join("\n");
        const csv = `Entity Type,Fee Head\n${entityType},${entity || "All"}\nOpening Balance,${openingBalance.toFixed(2)}\n\n${header}\n${body}\n\nTotal Debit,${totalDebit.toFixed(2)}\nTotal Credit,${totalCredit.toFixed(2)}\nClosing Balance,${closingBalance.toFixed(2)}\n`;
        return new NextResponse(csv, {
          status: 200,
          headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="debit-credit-statement.csv"` },
        });
      }

      return NextResponse.json({
        entityType,
        entity: entity || "All",
        debitMeaning: "Debit = charge raised (money owed by student).",
        creditMeaning: "Credit = collection allocated (money received).",
        balanceMeaning: "Running balance = outstanding dues (charges - collections).",
        dateBasis: "Transaction date within range; opening balance = debits - credits before from-date.",
        fromDate,
        toDate,
        filters: { campus, entity, entityType },
        options: await getOptions(),
        openingBalance,
        lines: statement,
        totals: { debit: totalDebit, credit: totalCredit, closingBalance },
        userRole: user.role,
      });
    }

    /* --------------------------- Expense Category --------------------------- */
    const expenseScope = `FROM expense_ledger_entries el
         JOIN expenses e ON e.id = el.expense_id
         JOIN expense_categories ec ON ec.id = el.category_id`;
    const expenseFilters = `${entity ? "AND ec.name = ?" : ""} ${campus ? "AND e.campus = ?" : ""}`;
    const expenseParams = [entity, campus].filter(Boolean);
    const [opening] = (await q(
      `SELECT COALESCE(SUM(CASE el.entry_type
          WHEN 'Post' THEN el.amount WHEN 'Reversal' THEN -el.amount ELSE 0 END), 0) AS balance
         ${expenseScope}
        WHERE el.created_at < ? ${expenseFilters}`,
      [fromDate, ...expenseParams],
    )) as { balance: string }[];
    const openingBalance = round2(Number(opening.balance));

    const lines = (await q(
      `SELECT DATE_FORMAT(el.created_at, '%Y-%m-%d') AS txnDate, e.expense_no AS ref, e.vendor AS party,
              CASE WHEN el.entry_type = 'Post' THEN el.amount ELSE 0 END AS debit,
              CASE WHEN el.entry_type = 'Reversal' THEN el.amount ELSE 0 END AS credit,
              e.id AS expenseId
         ${expenseScope}
        WHERE el.created_at >= ? AND el.created_at < DATE_ADD(?, INTERVAL 1 DAY) ${expenseFilters}
        ORDER BY el.created_at, el.id`,
      [fromDate, toDate, ...expenseParams],
    )) as Record<string, unknown>[];

    let running = openingBalance;
    const statement = (lines as Record<string, unknown>[]).map((l) => {
      const debit = round2(Number(l.debit) || 0);
      const credit = round2(Number(l.credit) || 0);
      running = round2(running + debit - credit);
      return {
        date: String(l.txnDate).slice(0, 10),
        debit,
        credit,
        runningBalance: running,
        source: String(l.ref || ""),
        party: String(l.party || ""),
        expenseId: l.expenseId === null ? null : Number(l.expenseId),
      };
    });

    const totalDebit = round2(statement.reduce((a, l) => a + l.debit, 0));
    const totalCredit = round2(statement.reduce((a, l) => a + l.credit, 0));
    const closingBalance = round2(openingBalance + totalDebit - totalCredit);

    if (exportCsv) {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
      }
      const header = "Date,Source,Party,Debit,Credit,Running Balance";
      const body = statement.map((l) => `${l.date},${l.source},"${l.party}",${l.debit.toFixed(2)},${l.credit.toFixed(2)},${l.runningBalance.toFixed(2)}`).join("\n");
      const csv = `Entity Type,Expense Category\n${entityType},${entity || "All"}\nOpening Balance,${openingBalance.toFixed(2)}\n\n${header}\n${body}\n\nTotal Debit,${totalDebit.toFixed(2)}\nTotal Credit,${totalCredit.toFixed(2)}\nClosing Balance,${closingBalance.toFixed(2)}\n`;
      return new NextResponse(csv, {
        status: 200,
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="debit-credit-statement.csv"` },
      });
    }

    return NextResponse.json({
      entityType,
      entity: entity || "All",
      debitMeaning: "Debit = expense posted (money out of the account).",
      creditMeaning: "Credit = reversal (money back in).",
      balanceMeaning: "Running balance = net expense for the category.",
      dateBasis: "Ledger entry date within range; opening balance = debits - credits before from-date.",
      fromDate,
      toDate,
      filters: { campus, entity, entityType },
      options: await getOptions(),
      openingBalance,
      lines: statement,
      totals: { debit: totalDebit, credit: totalCredit, closingBalance },
      userRole: user.role,
    });
  } catch (err) {
    console.error("debit credit statement failed", err);
    return NextResponse.json({ error: "The debit & credit statement could not be generated." }, { status: 500 });
  }
}
