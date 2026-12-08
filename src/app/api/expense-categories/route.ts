import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";

/**
 * Expense Management > Expense Categories (PRD).
 *
 *   "Name, code, ledger mapping, campus scope aur Active status >
 *    Save > expense entry mein selectable. Used category archive only;
 *    category change past postings ko silently reclassify na kare.
 *    Examples: utilities, maintenance, stationery aur rent."
 *
 * The contract this module keeps:
 *
 *  - A category is the EXPENSE GRID'S own master row: name + code +
 *    the ledger account the ledgers post under + the campus scope it
 *    serves + an Active/Archived switch. Once saved it is selectable
 *    in the expense entry form (Add / Manage Expense).
 *  - There is NO delete. A category leaves the register through
 *    ARCHIVE only: an archived row keeps its history, disappears from
 *    the expense entry dropdown, and can be re-activated.
 *  - A category that expenses or ledger rows already reference is
 *    FROZEN for field edits: its name, code, ledger mapping and campus
 *    scope cannot be changed, because the expense and ledger rows join
 *    the category by id and a silent edit would reclassify past
 *    postings. The used category moves through archive only - the
 *    view says so, the API enforces it with 409.
 *  - The optional monthly budget and the approval threshold stay
 *    editable on a used row: changing a rule is forward-looking, it
 *    never rewrites the past.
 */

const CAMPUSES = ["All Campuses", "Main Campus"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const [rows, counters] = (await Promise.all([
      q(
        `SELECT c.id, c.name, c.code, c.ledger_account, c.campus_scope, c.monthly_budget,
                c.approval_threshold, c.is_active, DATE_FORMAT(c.created_at, '%Y-%m-%d') AS createdAt,
                (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expenseCount,
                (SELECT COUNT(*) FROM expense_ledger_entries l WHERE l.category_id = c.id) AS ledgerCount,
                COALESCE((SELECT SUM(CASE WHEN l.entry_type = 'Post' THEN l.amount ELSE -l.amount END)
                             FROM expense_ledger_entries l WHERE l.category_id = c.id), 0) AS postedSpend
           FROM expense_categories c
          ORDER BY c.is_active DESC, c.name`,
      ),
      q(
        `SELECT
           (SELECT COUNT(*) FROM expense_categories) AS total,
           (SELECT COUNT(*) FROM expense_categories WHERE is_active = 1) AS active,
           (SELECT COUNT(*) FROM expense_categories WHERE is_active = 0) AS archived,
           (SELECT COUNT(*) FROM expense_categories c
              WHERE EXISTS (SELECT 1 FROM expenses e WHERE e.category_id = c.id)
                 OR EXISTS (SELECT 1 FROM expense_ledger_entries l WHERE l.category_id = c.id)) AS used
           FROM DUAL`,
      ),
    ])) as [Record<string, unknown>[], Record<string, unknown>[]];

    const c0 = counters[0];
    const month = new URL(request.url).searchParams.get("period");

    return NextResponse.json({
      options: {
        campuses: CAMPUSES,
        /* campuses the school actually uses, for the campus-scope select */
        schoolCampuses: ["All Campuses", ...CAMPUSES.slice(1)],
        month: month || "",
      },
      rows: rows.map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        code: String(row.code || ""),
        ledgerAccount: String(row.ledger_account || ""),
        campusScope: String(row.campus_scope || "All Campuses"),
        monthlyBudget: row.monthly_budget === null ? null : round2(Number(row.monthly_budget) || 0),
        approvalThreshold: row.approval_threshold === null ? null : round2(Number(row.approval_threshold) || 0),
        isActive: Number(row.is_active) === 1,
        createdAt: String(row.createdAt || ""),
        expenseCount: Number(row.expenseCount) || 0,
        ledgerCount: Number(row.ledgerCount) || 0,
        postedSpend: round2(Number(row.postedSpend) || 0),
        used: Number(row.expenseCount) > 0 || Number(row.ledgerCount) > 0,
      })),
      counters: {
        total: Number(c0?.total) || 0,
        active: Number(c0?.active) || 0,
        archived: Number(c0?.archived) || 0,
        used: Number(c0?.used) || 0,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("expense categories GET failed", err);
    return NextResponse.json({ error: "The expense categories could not be listed." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 16);

    /* toggle active/archived - the ONLY lifecycle a used category has */
    if (kind === "toggle") {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No category selected." }, { status: 400 });
      const [rows] = await db.query("SELECT id, name, is_active FROM expense_categories WHERE id = ?", [id]);
      const cat = (rows as { id: number; name: string; is_active: number }[])[0];
      if (!cat) return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });
      const next = Number(cat.is_active) === 1 ? 0 : 1;
      await db.query("UPDATE expense_categories SET is_active = ? WHERE id = ?", [next, id]);
      return NextResponse.json({
        message:
          next === 1
            ? `${cat.name} re-activated - it is selectable in the expense entry again.`
            : `${cat.name} ARCHIVED - the history stays, it leaves the expense entry dropdown. No delete.`,
      });
    }

    /* budget + threshold stay editable even on a USED row: they are
       forward-looking rules and never rewrite the past. */
    if (kind === "rules") {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No category selected." }, { status: 400 });
      const hasBudget = body.monthlyBudget !== "" && body.monthlyBudget !== undefined && body.monthlyBudget !== null;
      const hasThreshold = body.approvalThreshold !== "" && body.approvalThreshold !== undefined && body.approvalThreshold !== null;
      const monthlyBudget = hasBudget ? round2(Number(body.monthlyBudget)) : null;
      const approvalThreshold = hasThreshold ? round2(Number(body.approvalThreshold)) : null;
      const [result] = await db.query(
        "UPDATE expense_categories SET monthly_budget = ?, approval_threshold = ? WHERE id = ?",
        [monthlyBudget, approvalThreshold, id],
      );
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });
      }
      return NextResponse.json({
        message: `Rules updated - budget and threshold are forward-looking, past postings stay untouched.`,
      });
    }

    if (kind !== "save") {
      return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
    }

    /* ------------------------------ save ------------------------------ */
    const id = Number(body.id) || 0;
    const name = text(body.name, 80);
    const code = text(body.code, 16).toUpperCase();
    const ledgerAccount = text(body.ledgerAccount, 60);
    const campusScope = text(body.campusScope, 100) || "All Campuses";
    const hasBudget = body.monthlyBudget !== "" && body.monthlyBudget !== undefined && body.monthlyBudget !== null;
    const hasThreshold = body.approvalThreshold !== "" && body.approvalThreshold !== undefined && body.approvalThreshold !== null;
    const monthlyBudget = hasBudget ? round2(Number(body.monthlyBudget)) : null;
    const approvalThreshold = hasThreshold ? round2(Number(body.approvalThreshold)) : null;

    if (!name) return NextResponse.json({ error: "The category name is required." }, { status: 400 });
    if (!code) return NextResponse.json({ error: "The category code is required." }, { status: 400 });
    if (!ledgerAccount) return NextResponse.json({ error: "The ledger mapping is required." }, { status: 400 });
    if (!CAMPUSES.includes(campusScope)) {
      return NextResponse.json({ error: "The campus scope must be All Campuses or a campus of the school." }, { status: 400 });
    }
    if (monthlyBudget !== null && monthlyBudget < 0) {
      return NextResponse.json({ error: "The monthly budget cannot be negative." }, { status: 400 });
    }
    if (approvalThreshold !== null && approvalThreshold < 0) {
      return NextResponse.json({ error: "The approval threshold cannot be negative." }, { status: 400 });
    }

    if (id) {
      /* ---- edit: the used-category rule decides what may change ---- */
      const [rows] = await db.query(
        `SELECT c.id, c.name, c.code, c.ledger_account, c.campus_scope,
                (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expenseCount,
                (SELECT COUNT(*) FROM expense_ledger_entries l WHERE l.category_id = c.id) AS ledgerCount
           FROM expense_categories c WHERE c.id = ?`,
        [id],
      );
      const existing = (rows as {
        id: number; name: string; code: string; ledger_account: string; campus_scope: string;
        expenseCount: number; ledgerCount: number;
      }[])[0];
      if (!existing) return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });

      const used = existing.expenseCount > 0 || existing.ledgerCount > 0;
      if (used) {
        /* past postings join the category by id - editing the identity
           would reclassify expense + ledger history silently. Archive ONLY. */
        return NextResponse.json(
          {
            error:
              `${existing.name} is USED (${existing.expenseCount} expenses, ${existing.ledgerCount} ledger rows) - it is archive-only. ` +
              `Name, code, ledger mapping aur campus scope change karne se past postings silently reclassify ho jati, ` +
              `is liye a used category's identity is frozen; sirf Active/Archive switch kaam karta hai.`,
          },
          { status: 409 },
        );
      }

      /* an unused row edits freely - it has no history to reclassify */
      const [dupName] = await db.query(
        "SELECT id FROM expense_categories WHERE name = ? AND id <> ?",
        [name, id],
      );
      if ((dupName as unknown[]).length) {
        return NextResponse.json({ error: `A category named ${name} already exists.` }, { status: 409 });
      }
      const [dupCode] = await db.query(
        "SELECT id FROM expense_categories WHERE code = ? AND id <> ? AND code <> ''",
        [code, id],
      );
      if ((dupCode as unknown[]).length) {
        return NextResponse.json({ error: `The code ${code} already belongs to another category.` }, { status: 409 });
      }

      await db.query(
        `UPDATE expense_categories
            SET name = ?, code = ?, ledger_account = ?, campus_scope = ?,
                monthly_budget = ?, approval_threshold = ?
          WHERE id = ?`,
        [name, code, ledgerAccount, campusScope, monthlyBudget, approvalThreshold, id],
      );
      return NextResponse.json({
        message: `${name} (${code}) updated - ledger ${ledgerAccount}, scope ${campusScope}.`,
      });
    }

    /* ---- create - duplicates block by name AND code ---- */
    const [dupName] = await db.query("SELECT id FROM expense_categories WHERE name = ?", [name]);
    if ((dupName as unknown[]).length) {
      return NextResponse.json({ error: `A category named ${name} already exists - use its row.` }, { status: 409 });
    }
    const [dupCode] = await db.query("SELECT id FROM expense_categories WHERE code = ? AND code <> ''", [code]);
    if ((dupCode as unknown[]).length) {
      return NextResponse.json({ error: `The code ${code} already belongs to another category.` }, { status: 409 });
    }

    const [result] = await db.query(
      `INSERT INTO expense_categories (name, code, ledger_account, campus_scope, monthly_budget, approval_threshold, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [name, code, ledgerAccount, campusScope, monthlyBudget, approvalThreshold, actor],
    );
    return NextResponse.json({
      message: `${name} (${code}) saved - now selectable in the expense entry (ledger ${ledgerAccount}).`,
      id: Number((result as { insertId: number }).insertId),
    });
  } catch (err) {
    console.error("expense categories POST failed", err);
    return NextResponse.json({ error: "The category action could not be completed." }, { status: 500 });
  }
}
