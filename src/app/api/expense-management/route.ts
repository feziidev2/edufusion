import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";
import { pickQuery, rawQuery } from "@/lib/query-params";

/**
 * Expense Management > Add / Manage Expense (PRD).
 *
 *   "Fields: date, campus, category, payee/vendor, amount, description,
 *    payment account, method, reference, invoice/receipt attachment aur
 *    approval status. Enter draft > duplicate invoice/vendor check >
 *    Submit > approver approve/reject > Record Payment/Post > expense
 *    ledger update. Unpaid approved bill aur paid expense distinct hon.
 *    Edit posted expense via reversal/adjustment; budget threshold
 *    optional approval rule."
 *
 * The contract this module keeps:
 *
 *  - The approval status is REAL state, not a label: a bill goes
 *    Draft > Submitted > Approved (UNPAID - still owing the vendor) >
 *    Posted (PAID - moved out of the payment account). Approved and
 *    Posted are different screens' answers, never merged.
 *  - Paying (Post) is the only act that writes the expense ledger:
 *    debit the category, credit the payment account. Account balances
 *    are derived from the ledger, never stored.
 *  - A posted expense is never edited in place: it leaves through a
 *    reversal entry (full, with a note) and optionally spawns a linked
 *    adjustment draft that re-enters the same pipeline.
 *  - The budget threshold is an OPTIONAL approval rule per category:
 *    an approve that would push the category past its monthly budget -
 *    or past its threshold - needs an admin, and sets the row's
 *    over-budget flag so the approver sees why.
 *  - Duplicate invoice/vendor check guards Submit: same vendor +
 *    reference + amount already in the pipeline blocks with 409 and
 *    names the duplicates; the officer can still force if it is a real
 *    separate bill.
 */

const METHODS = ["Cash", "Bank Transfer", "Cheque", "Mobile Wallet"];
const STATUSES = ["Draft", "Submitted", "Approved", "Rejected", "Posted", "Reversed"];

/* approve + post + reverse are office-of-records acts */
const ADMIN_ROLES = ["admin"];

/* duplicate rows cross the wire camelCase so the register chips read cleanly */
function mapDupRows(rows: Record<string, unknown>[]) {
  return rows.map((d) => ({
    id: Number(d.id),
    expenseNo: String(d.expense_no || d.expenseNo || ""),
    vendor: String(d.vendor || ""),
    status: String(d.status || ""),
    amount: round2(Number(d.amount) || 0),
    reference: String(d.reference || ""),
    expenseDate: String(
      d.expenseDate || d.expense_date || "",
    ),
  }));
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** category spend so far this month (ledger: Posts minus Reversals) */
async function categorySpend(categoryId: number) {
  const [rows] = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN l.entry_type = 'Post' THEN l.amount ELSE -l.amount END), 0) AS spend
       FROM expense_ledger_entries l
       JOIN expenses e ON e.id = l.expense_id
      WHERE l.category_id = ? AND DATE_FORMAT(e.expense_date, '%Y-%m') = DATE_FORMAT(CURRENT_DATE, '%Y-%m')`,
    [categoryId],
  );
  return round2(Number((rows as { spend: string | number }[])[0]?.spend) || 0);
}

/* ================================= GET ==================================== */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = rawQuery(request);
  const status = text(pickQuery(query, "status"), 20);
  const excludeReversed = pickQuery(query, "excludeReversed") === "1";
  const campus = text(pickQuery(query, "campus"), 100);
  const category = text(pickQuery(query, "category"), 80);
  const period = text(pickQuery(query, "period"), 7);
  const search = text(pickQuery(query, "search"), 80);
  const detailId = Number(pickQuery(query, "detail"));

  /* ------------------------------ detail ------------------------------ */
  if (detailId) {
    try {
      const [expenseRows, ledgerRows, childRows] = (await Promise.all([
        db.query(
          `SELECT e.id, e.expense_no, DATE_FORMAT(e.expense_date, '%Y-%m-%d') AS expenseDate, e.campus,
                  c.name AS categoryName, c.code AS categoryCode, c.monthly_budget AS monthlyBudget,
                  e.category_id, e.vendor, e.description, e.amount, a.name AS accountName, a.account_type AS accountType,
                  e.method, e.reference, e.attachment_name, e.attachment_url, e.status,
                  e.adjustment_of, e.approved_by, DATE_FORMAT(e.approved_at, '%Y-%m-%d %H:%i') AS approvedAt,
                  COALESCE(e.rejection_reason, '') AS rejectionReason,
                  DATE_FORMAT(e.posted_at, '%Y-%m-%d %H:%i') AS postedAt, e.posted_by,
                  DATE_FORMAT(e.reversed_at, '%Y-%m-%d %H:%i') AS reversedAt, e.reversed_by,
                  COALESCE(e.reversal_note, '') AS reversalNote, e.over_budget_flag,
                  e.created_by, DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i') AS createdAt
             FROM expenses e
             JOIN expense_categories c ON c.id = e.category_id
             JOIN expense_accounts a ON a.id = e.account_id
            WHERE e.id = ?`,
          [detailId],
        ).then(([r]) => r),
        db.query(
          `SELECT entry_type, amount, note, created_by, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
             FROM expense_ledger_entries WHERE expense_id = ? ORDER BY id`,
          [detailId],
        ).then(([r]) => r),
        db.query(
          `SELECT id, expense_no, amount, status, DATE_FORMAT(expense_date, '%Y-%m-%d') AS expenseDate,
                  COALESCE(approved_by, '') AS approvedBy
             FROM expenses WHERE adjustment_of = ? ORDER BY id DESC`,
          [detailId],
        ).then(([r]) => r),
      ])) as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]];

      const exp = expenseRows[0];
      if (!exp) return NextResponse.json({ error: "That expense no longer exists." }, { status: 404 });

      const spend = await categorySpend(Number(exp.category_id));

      return NextResponse.json({
        detail: {
          ...exp,
          amount: round2(Number(exp.amount) || 0),
          monthlyBudget: exp.monthlyBudget === null ? null : round2(Number(exp.monthlyBudget) || 0),
          overBudgetFlag: Number(exp.over_budget_flag) === 1,
          categorySpendThisMonth: spend,
        },
        ledger: ledgerRows.map((l) => ({
          entryType: String(l.entry_type),
          amount: round2(Number(l.amount) || 0),
          note: String(l.note || ""),
          createdBy: String(l.created_by || ""),
          createdAt: String(l.createdAt || ""),
        })),
        adjustments: childRows.map((c) => ({
          id: Number(c.id),
          expenseNo: String(c.expense_no),
          amount: round2(Number(c.amount) || 0),
          status: String(c.status),
          expenseDate: String(c.expenseDate || ""),
          approvedBy: String(c.approvedBy || ""),
        })),
        userRole: user.role,
      });
    } catch (err) {
      console.error("expense detail failed", err);
      return NextResponse.json({ error: "The expense detail could not be opened." }, { status: 500 });
    }
  }

  try {
    const where: string[] = [];
    const params: unknown[] = [];
    if (status) {
      where.push("e.status = ?");
      params.push(status);
    } else if (excludeReversed) {
      where.push("e.status <> 'Reversed'");
    }
    if (campus) {
      where.push("e.campus = ?");
      params.push(campus);
    }
    if (period && /^\d{4}-\d{2}$/.test(period)) {
      where.push("DATE_FORMAT(e.expense_date, '%Y-%m') = ?");
      params.push(period);
    }
    if (category) {
      where.push("c.name = ?");
      params.push(category);
    }
    if (search) {
      where.push("(e.vendor LIKE ? OR e.description LIKE ? OR e.reference LIKE ? OR e.expense_no LIKE ?)");
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [optionRows] = (await Promise.all([
      Promise.all([
        q("SELECT id, name, code, monthly_budget, approval_threshold, is_active, campus_scope FROM expense_categories ORDER BY name"),
        q("SELECT id, name, account_type, account_reference FROM expense_accounts WHERE is_active = 1 ORDER BY name"),
        q("SELECT DISTINCT e.campus AS v FROM expenses e ORDER BY v"),
        q("SELECT DISTINCT DATE_FORMAT(e.expense_date, '%Y-%m') AS v FROM expenses e ORDER BY v DESC"),
        q("SELECT DISTINCT e.vendor AS v FROM expenses e WHERE e.vendor <> '' ORDER BY v LIMIT 200"),
      ]),
    ])) as unknown as [[Record<string, unknown>[], Record<string, unknown>[], { v: string }[], { v: string }[], { v: string }[]]];

    const rows = (await q(
      `SELECT e.id, e.expense_no, DATE_FORMAT(e.expense_date, '%Y-%m-%d') AS expenseDate, e.campus,
              c.name AS categoryName, e.vendor, e.description, e.amount,
              a.name AS accountName, e.method, e.reference, e.attachment_name, e.status,
              e.approved_by, DATE_FORMAT(e.approved_at, '%Y-%m-%d %H:%i') AS approvedAt,
              DATE_FORMAT(e.posted_at, '%Y-%m-%d %H:%i') AS postedAt,
              COALESCE(e.rejection_reason, '') AS rejectionReason,
              e.over_budget_flag, e.adjustment_of, e.created_by
         FROM expenses e
         JOIN expense_categories c ON c.id = e.category_id
         JOIN expense_accounts a ON a.id = e.account_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY e.expense_date DESC, e.id DESC
        LIMIT 300`,
      params,
    )) as Record<string, unknown>[];

    /* counters + the month's category-vs-budget view */
    const counters = (await q(
      `SELECT
         (SELECT COUNT(*) FROM expenses WHERE status = 'Draft') AS drafts,
         (SELECT COUNT(*) FROM expenses WHERE status = 'Submitted') AS pendingApproval,
         (SELECT COUNT(*) FROM expenses WHERE status = 'Approved') AS approvedUnpaid,
         (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE status = 'Approved') AS unpaidAmount,
         (SELECT COUNT(*) FROM expenses WHERE status = 'Rejected') AS rejected,
         (SELECT COUNT(*) FROM expenses WHERE status = 'Reversed') AS reversed,
         (SELECT COUNT(*) FROM expenses WHERE status = 'Posted' AND DATE_FORMAT(expense_date, '%Y-%m') = DATE_FORMAT(CURRENT_DATE, '%Y-%m')) AS postedThisMonth,
         (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE status = 'Posted' AND DATE_FORMAT(expense_date, '%Y-%m') = DATE_FORMAT(CURRENT_DATE, '%Y-%m')) AS postedAmountThisMonth,
         (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE status IN ('Approved', 'Posted') AND DATE_FORMAT(expense_date, '%Y-%m') = DATE_FORMAT(CURRENT_DATE, '%Y-%m')) AS monthTotal
       FROM DUAL`,
    )) as { drafts: number; pendingApproval: number; approvedUnpaid: number; unpaidAmount: string; rejected: number; reversed: number; postedThisMonth: number; postedAmountThisMonth: string; monthTotal: string }[];

    const budgetRows = (await q(
      `SELECT c.id, c.name, c.monthly_budget,
              COALESCE(SUM(CASE WHEN l.entry_type = 'Post' THEN l.amount ELSE -l.amount END), 0) AS spend
         FROM expense_categories c
         LEFT JOIN expense_ledger_entries l ON l.category_id = c.id
         LEFT JOIN expenses e2 ON e2.id = l.expense_id AND DATE_FORMAT(e2.expense_date, '%Y-%m') = DATE_FORMAT(CURRENT_DATE, '%Y-%m')
        WHERE c.is_active = 1
        GROUP BY c.id
        ORDER BY c.name`,
    )) as { id: number; name: string; monthly_budget: string | null; spend: string }[];

    const accountRows = (await q(
      `SELECT a.id, a.name, a.account_type,
              COALESCE((SELECT SUM(CASE WHEN l.entry_type = 'Post' THEN -l.amount ELSE l.amount END)
                          FROM expense_ledger_entries l
                         WHERE l.account_id = a.id), 0) AS balance
         FROM expense_accounts a
        WHERE a.is_active = 1
        ORDER BY a.name`,
    )) as { id: number; name: string; account_type: string; balance: string }[];

    const first = counters?.[0];
    return NextResponse.json({
      options: {
        categories: optionRows[0].map((c) => ({
          id: Number(c.id),
          name: String(c.name),
          code: String(c.code || ""),
          monthlyBudget: c.monthly_budget === null ? null : round2(Number(c.monthly_budget) || 0),
          approvalThreshold: c.approval_threshold === null ? null : round2(Number(c.approval_threshold) || 0),
          isActive: Number(c.is_active) === 1,
          campusScope: String(c.campus_scope || "All Campuses"),
        })),
        accounts: optionRows[1].map((a) => ({
          id: Number(a.id),
          name: String(a.name),
          accountType: String(a.account_type),
          accountReference: String(a.account_reference || ""),
        })),
        campuses: ["Main Campus", ...optionRows[2].map((r) => r.v).filter((v) => v && v !== "Main Campus")],
        periods: optionRows[3].map((r) => r.v),
        vendors: optionRows[4].map((r) => r.v),
        methods: METHODS,
        statuses: STATUSES,
      },
      rows: rows.map((row) => ({
        id: Number(row.id),
        expenseNo: String(row.expense_no),
        expenseDate: String(row.expenseDate),
        campus: String(row.campus),
        categoryName: String(row.categoryName),
        vendor: String(row.vendor),
        description: String(row.description),
        amount: round2(Number(row.amount) || 0),
        accountName: String(row.accountName),
        method: String(row.method),
        reference: String(row.reference || ""),
        attachmentName: String(row.attachment_name || ""),
        status: String(row.status),
        approvedBy: row.approved_by ? String(row.approved_by) : "",
        approvedAt: String(row.approvedAt || ""),
        postedAt: String(row.postedAt || ""),
        rejectionReason: String(row.rejectionReason || ""),
        overBudgetFlag: Number(row.over_budget_flag) === 1,
        adjustmentOf: row.adjustment_of === null ? null : Number(row.adjustment_of),
        createdBy: String(row.created_by),
      })),
      counters: {
        drafts: Number(first?.drafts) || 0,
        pendingApproval: Number(first?.pendingApproval) || 0,
        approvedUnpaid: Number(first?.approvedUnpaid) || 0,
        unpaidAmount: round2(Number(first?.unpaidAmount) || 0),
        rejected: Number(first?.rejected) || 0,
        reversed: Number(first?.reversed) || 0,
        postedThisMonth: Number(first?.postedThisMonth) || 0,
        postedAmountThisMonth: round2(Number(first?.postedAmountThisMonth) || 0),
        monthTotal: round2(Number(first?.monthTotal) || 0),
      },
      budgets: budgetRows.map((b) => ({
        categoryId: Number(b.id),
        name: String(b.name),
        monthlyBudget: b.monthly_budget === null ? null : round2(Number(b.monthly_budget) || 0),
        spend: round2(Number(b.spend) || 0),
      })),
      accountBalances: accountRows.map((a) => ({
        id: Number(a.id),
        name: String(a.name),
        accountType: String(a.account_type),
        balance: round2(Number(a.balance) || 0),
      })),
      userRole: user.role,
    });
  } catch (err) {
    console.error("expenses GET failed", err);
    return NextResponse.json({ error: "The expense register could not be listed." }, { status: 500 });
  }
}

/* ================================ POST ==================================== */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);

    /* ------------------------- save a draft / edit a draft ------------------------- */
    if (kind === "save") {
      const expenseDate = text(body.expenseDate, 10);
      const vendor = text(body.vendor, 120);
      const amount = round2(Number(body.amount) || 0);
      const categoryId = Number(body.categoryId);
      const accountId = Number(body.accountId);
      if (!expenseDate || !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
        return NextResponse.json({ error: "The expense date is required." }, { status: 400 });
      }
      if (!vendor) return NextResponse.json({ error: "The payee / vendor is required." }, { status: 400 });
      if (!(amount > 0)) return NextResponse.json({ error: "The amount must be greater than zero." }, { status: 400 });
      if (!categoryId) return NextResponse.json({ error: "Choose the expense category." }, { status: 400 });
      if (!accountId) return NextResponse.json({ error: "Choose the payment account." }, { status: 400 });

      /* the category must be selectable for this bill: active - archived
         categories leave the dropdown - and in this campus's scope */
      const campus = text(body.campus, 100) || "Main Campus";
      const [catRows] = await db.query(
        "SELECT id, name, is_active, campus_scope FROM expense_categories WHERE id = ?",
        [categoryId],
      );
      const cat = (catRows as { id: number; name: string; is_active: number; campus_scope: string }[])[0];
      if (!cat) return NextResponse.json({ error: "That expense category does not exist." }, { status: 404 });
      if (Number(cat.is_active) !== 1) {
        return NextResponse.json({ error: `${cat.name} is archived - pick an active category.` }, { status: 409 });
      }
      if (cat.campus_scope !== "All Campuses" && cat.campus_scope !== campus) {
        return NextResponse.json(
          { error: `${cat.name} serves ${cat.campus_scope} only - it does not cover ${campus}.` },
          { status: 409 },
        );
      }

      const editId = Number(body.id) || 0;
      if (editId) {
        const [rows] = await db.query(
          "SELECT status, adjustment_of FROM expenses WHERE id = ?",
          [editId],
        );
        const existing = (rows as { status: string; adjustment_of: number | null }[])[0];
        if (!existing) return NextResponse.json({ error: "That expense no longer exists." }, { status: 404 });
        /* only editable states: drafts Pipelines freeze once submitted */
        if (existing.status !== "Draft" && !(existing.adjustment_of && existing.status === "Draft")) {
          return NextResponse.json(
            { error: `A ${existing.status} expense is frozen - submitted bills move through approval, posted ones through reversal/adjustment.` },
            { status: 409 },
          );
        }
        const [updated] = await db.query(
          `UPDATE expenses
              SET expense_date = ?, campus = ?, category_id = ?, vendor = ?, description = ?, amount = ?,
                  account_id = ?, method = ?, reference = ?, attachment_name = ?, attachment_url = ?
            WHERE id = ? AND status = 'Draft'`,
          [
            expenseDate, text(body.campus, 100) || "Main Campus", categoryId, vendor,
            text(body.description, 255), amount, accountId, text(body.method, 20) || "Cash",
            text(body.reference, 60), text(body.attachmentName, 160), text(body.attachmentUrl, 255), editId,
          ],
        );
        if ((updated as { affectedRows: number }).affectedRows !== 1) {
          return NextResponse.json({ error: "This draft was removed or submitted. Refresh the expense register." }, { status: 409 });
        }
        return NextResponse.json({ message: `Draft ${amount.toFixed(2)} updated for ${vendor}.`, id: editId });
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [result] = await connection.query(
          `INSERT INTO expenses
             (expense_no, expense_date, campus, category_id, vendor, description, amount,
              account_id, method, reference, attachment_name, attachment_url, status, created_by)
           VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?)`,
          [
            expenseDate, text(body.campus, 100) || "Main Campus", categoryId, vendor,
            text(body.description, 255), amount, accountId, text(body.method, 20) || "Cash",
            text(body.reference, 60), text(body.attachmentName, 160), text(body.attachmentUrl, 255), actor,
          ],
        );
        const id = Number((result as { insertId: number }).insertId);
        const expenseNo = buildReceiptNo("EXP", id, todayIso());
        await connection.query("UPDATE expenses SET expense_no = ? WHERE id = ?", [expenseNo, id]);
        await connection.commit();
        return NextResponse.json({ message: `Draft ${expenseNo} saved for ${vendor} - PKR ${amount.toFixed(2)}.`, id, expenseNo });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    const id = Number(body.id);
    if (!id) return NextResponse.json({ error: "No expense selected." }, { status: 400 });

    if (kind === "delete") {
      if (!ADMIN_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Deleting an expense draft needs admin permission." }, { status: 403 });
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [records] = await connection.query(
          "SELECT expense_no, vendor, amount, status FROM expenses WHERE id = ? FOR UPDATE",
          [id],
        );
        const draft = (records as { expense_no: string; vendor: string; amount: string; status: string }[])[0];
        if (!draft) {
          await connection.rollback();
          return NextResponse.json({ error: "That expense no longer exists." }, { status: 404 });
        }
        const [removed] = await connection.query(
          `DELETE e FROM expenses e
           LEFT JOIN expenses adjustment ON adjustment.adjustment_of = e.id
           WHERE e.id = ? AND e.status = 'Draft' AND e.posted_at IS NULL AND adjustment.id IS NULL
             AND NOT EXISTS (SELECT 1 FROM expense_ledger_entries l WHERE l.expense_id = e.id)`,
          [id],
        );
        if ((removed as { affectedRows: number }).affectedRows !== 1) {
          await connection.rollback();
          return NextResponse.json({ error: "Only an unposted draft without ledger entries or linked adjustments can be deleted. Reverse posted payments from the register." }, { status: 409 });
        }
        await connection.query(
          "INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)",
          [actor, "expense draft deleted", `${draft.expense_no} (#${id}), ${draft.vendor}, PKR ${draft.amount}. Status changed from ${draft.status} to deleted.`],
        );
        await connection.commit();
        return NextResponse.json({ message: `Draft ${draft.expense_no} deleted.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    const [stateRows] = await db.query(
      `SELECT e.id, e.expense_no, e.status, e.vendor, e.amount, e.reference, e.category_id, e.account_id, e.campus,
              e.approved_by, e.over_budget_flag, e.adjustment_of,
              c.name AS categoryName, c.monthly_budget, c.approval_threshold
         FROM expenses e JOIN expense_categories c ON c.id = e.category_id
        WHERE e.id = ?`,
      [id],
    );
    const exp = (stateRows as {
      id: number; expense_no: string; status: string; vendor: string; amount: string;
      reference: string; category_id: number; account_id: number; campus: string; approved_by: string | null;
      over_budget_flag: number; adjustment_of: number | null;
      categoryName: string; monthly_budget: string | null; approval_threshold: string | null;
    }[])[0];
    if (!exp) return NextResponse.json({ error: "That expense no longer exists." }, { status: 404 });

    /* ------------------- duplicate invoice / vendor check ------------------- */
    if (kind === "dup-check") {
      const [dupRows] = await db.query(
        `SELECT id, expense_no, vendor, amount, status, reference, DATE_FORMAT(expense_date, '%Y-%m-%d') AS expenseDate
           FROM expenses
          WHERE id <> ? AND vendor = ? AND amount = ? AND status IN ('Submitted', 'Approved', 'Posted')
          ORDER BY id DESC LIMIT 5`,
        [id, exp.vendor, exp.amount],
      );
      const duplicates = mapDupRows(dupRows as Record<string, unknown>[]);
      if (duplicates.length && exp.reference) {
        const exact = await db.query(
          `SELECT COUNT(*) AS n FROM expenses
            WHERE id <> ? AND vendor = ? AND reference = ? AND amount = ? AND status IN ('Submitted', 'Approved', 'Posted')`,
          [id, exp.vendor, exp.reference, exp.amount],
        );
        const nExact = Number((exact[0] as { n: number }[])[0].n);
        if (nExact) return NextResponse.json({ duplicates, duplicatesExact: true });
      }
      return NextResponse.json({ duplicates, duplicatesExact: false });
    }

    /* --------------------------- submit a draft --------------------------- */
    if (kind === "submit") {
      if (exp.status !== "Draft") {
        return NextResponse.json({ error: `Only a Draft can be submitted - this one is ${exp.status}.` }, { status: 409 });
      }
      /* the duplicate gate: an exact vendor + amount + reference bill is
         already moving through the books. With no reference set, same-amount
         vendor bills are legitimate - the register never blocks those. */
      const [dupRows] = await db.query(
        `SELECT id, expense_no, vendor, amount, reference, status
           FROM expenses
          WHERE id <> ? AND vendor = ? AND amount = ? AND status IN ('Submitted', 'Approved', 'Posted')`,
        [id, exp.vendor, exp.amount],
      );
      const duplicates = mapDupRows(dupRows as Record<string, unknown>[]);
      const exact = exp.reference
        ? (duplicates as { reference?: string }[]).filter((d) => String(d.reference) === exp.reference).length
        : 0;
      if (duplicates.length && exact > 0 && !body.force) {
        return NextResponse.json(
          {
            error: `Duplicate check: ${duplicates
              .map((d) => `${d.expenseNo} (${d.vendor} ${String(d.status)})`)
              .join(", ")} already carry the same vendor + amount${exp.reference ? " + reference" : ""}. Tick \"Confirmed not duplicate\" to submit anyway.`,
            duplicates,
          },
          { status: 409 },
        );
      }

      const [result] = await db.query(
        "UPDATE expenses SET status = 'Submitted' WHERE id = ? AND status = 'Draft'",
        [id],
      );
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        return NextResponse.json({ error: "Only a Draft can be submitted - refresh and try again." }, { status: 409 });
      }
      return NextResponse.json({
        message: `${exp.expense_no} submitted for approval - ${exp.categoryName} / ${exp.vendor}, PKR ${round2(Number(exp.amount)).toFixed(2)}.`,
      });
    }

    /* --------------------------- approve / reject --------------------------- */
    if (kind === "approve" || kind === "reject") {
      if (exp.status !== "Submitted") {
        return NextResponse.json({ error: `Only a Submitted bill can be ${kind === "approve" ? "approved" : "rejected"} - this one is ${exp.status}.` }, { status: 409 });
      }
      if (!ADMIN_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Approving and rejecting needs admin permission." }, { status: 403 });
      }

      if (kind === "reject") {
        const reason = text(body.reason, 255);
        if (!reason) return NextResponse.json({ error: "A rejection reason is required." }, { status: 400 });
        await db.query(
          "UPDATE expenses SET status = 'Rejected', rejection_reason = ?, approved_by = NULL, approved_at = NULL WHERE id = ? AND status = 'Submitted'",
          [reason, id],
        );
        return NextResponse.json({ message: `${exp.expense_no} rejected: ${reason}` });
      }

      /* the optional budget-threshold approval rule: a bill that pushes the
         category past its monthly budget - or past its threshold - needs
         admin signoff beyond the ordinary approval */
      const spend = await categorySpend(exp.category_id);
      const budget = exp.monthly_budget === null ? null : round2(Number(exp.monthly_budget));
      const threshold = exp.approval_threshold === null ? null : round2(Number(exp.approval_threshold));
      const amount = round2(Number(exp.amount));
      const overBudget = budget !== null && spend + amount > budget;
      const overThreshold = threshold !== null && amount > threshold;
      if ((overBudget || overThreshold) && !body.adminOverride) {
        return NextResponse.json(
          {
            error:
              `Budget rule: ${exp.categoryName} spend so far PKR ${spend.toFixed(2)}` +
              (budget !== null ? ` against a PKR ${budget.toFixed(2)} budget` : "") +
              (threshold !== null ? `, and PKR ${amount.toFixed(2)} crosses the PKR ${threshold.toFixed(2)} threshold` : "") +
              ". This approval needs the admin override tick.",
            overBudget,
            overThreshold,
            budget,
            spend,
          },
          { status: 409 },
        );
      }
      await db.query(
        "UPDATE expenses SET status = 'Approved', approved_by = ?, approved_at = NOW(), over_budget_flag = ? WHERE id = ? AND status = 'Submitted'",
        [actor, overBudget || overThreshold ? 1 : 0, id],
      );
      return NextResponse.json({
        message:
          `${exp.expense_no} approved - UNPAID bill awaiting payment (${exp.categoryName}, PKR ${amount.toFixed(2)}).` +
          (overBudget || overThreshold ? " Approved under the ADMIN OVERRIDE of the budget rule - the row carries the over-budget flag." : ""),
        overBudget: overBudget || overThreshold,
      });
    }

    /* ------------------------- record payment / post ------------------------- */
    if (kind === "post") {
      if (exp.status !== "Approved") {
        return NextResponse.json({ error: `Only an Approved (unpaid) bill can be posted - this one is ${exp.status}.` }, { status: 409 });
      }
      if (!ADMIN_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Recording payment needs admin permission." }, { status: 403 });
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [postResult] = await connection.query(
          "UPDATE expenses SET status = 'Posted', posted_at = NOW(), posted_by = ? WHERE id = ? AND status = 'Approved'",
          [actor, id],
        );
        if ((postResult as { affectedRows: number }).affectedRows !== 1) {
          await connection.rollback();
          return NextResponse.json({ error: "Only an Approved bill can be posted - refresh and try again." }, { status: 409 });
        }
        /* the ledger moves: debit the category, credit (out of) the account */
        await connection.query(
          `INSERT INTO expense_ledger_entries (expense_id, entry_type, category_id, account_id, amount, note, created_by)
           VALUES (?, 'Post', ?, ?, ?, ?, ?)`,
          [id, exp.category_id, exp.account_id, exp.amount, `Paid ${exp.vendor} via ${exp.expense_no}`, actor],
        );
        await connection.commit();
        return NextResponse.json({
          message: `${exp.expense_no} PAID - PKR ${round2(Number(exp.amount)).toFixed(2)} recorded and the expense ledger updated (category ${exp.categoryName} charged from the payment account).`,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    /* --------------- edit a posted expense: reversal / adjustment --------------- */
    if (kind === "reverse") {
      if (exp.status !== "Posted") {
        return NextResponse.json({ error: `Only a Posted (paid) expense can be reversed - this one is ${exp.status}.` }, { status: 409 });
      }
      if (!ADMIN_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Reversing a paid expense needs admin permission." }, { status: 403 });
      }
      const note = text(body.note, 255);
      if (!note) return NextResponse.json({ error: "A reversal note is required." }, { status: 400 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [revResult] = await connection.query(
          "UPDATE expenses SET status = 'Reversed', reversed_at = NOW(), reversed_by = ?, reversal_note = ? WHERE id = ? AND status = 'Posted'",
          [actor, note, id],
        );
        if ((revResult as { affectedRows: number }).affectedRows !== 1) {
          await connection.rollback();
          return NextResponse.json({ error: "Only a Posted expense can be reversed - refresh and try again." }, { status: 409 });
        }
        await connection.query(
          `INSERT INTO expense_ledger_entries (expense_id, entry_type, category_id, account_id, amount, note, created_by)
           VALUES (?, 'Reversal', ?, ?, ?, ?, ?)`,
          [id, exp.category_id, exp.account_id, exp.amount, note, actor],
        );
        if (body.createAdjustment) {
          const [adjResult] = await connection.query(
            `INSERT INTO expenses
               (expense_no, expense_date, campus, category_id, vendor, description, amount,
                account_id, method, reference, attachment_name, attachment_url, status, adjustment_of, created_by)
             VALUES ('', CURRENT_DATE, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'Draft', ?, ?)`,
            [exp.campus, exp.category_id, exp.vendor, `Adjustment of ${exp.expense_no}: ${note}`, exp.amount, exp.account_id, "Cash", "", "", id, actor],
          );
          const adjId = Number((adjResult as { insertId: number }).insertId);
          const adjNo = buildReceiptNo("EXP", adjId, todayIso());
          await connection.query("UPDATE expenses SET expense_no = ? WHERE id = ?", [adjNo, adjId]);
        }
        await connection.commit();
        return NextResponse.json({
          message:
            `${exp.expense_no} REVERSED - the ledger entry is undone${body.createAdjustment ? " and a linked adjustment DRAFT was created for the corrected bill" : ""}. Never edit a paid row in place.`,
        });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("expenses POST failed", err);
    return NextResponse.json({ error: "The expense action could not be completed." }, { status: 500 });
  }
}
