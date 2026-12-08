import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Fee Types / Fee Heads (PRD module 17, the heads behind every charge).
 *
 * "head name*, code*, category*, recurring/one-time*, revenue/liability
 *  account mapping*, refundable flag, optional/mandatory, late-fee
 *  applicability aur Active status. Save > fee structures mein available.
 *  Tuition, admission, transport, exam aur refundable security distinct
 *  heads hon. Used head archive ho; historical invoices apna
 *  label/version rakhein."
 *
 * The rules this carries:
 *
 *   - A head with charges, a structure line or a plan is NEVER deleted.
 *     It is archived: kept in place, out of new billing.
 *   - A historical charge keeps its own label and the head code it billed
 *     with (fee_charges.fee_head / .head_code), so renaming or archiving a
 *     head never rewrites a past invoice.
 *   - The refundable security deposit is a distinct head, and it books
 *     against a liability account, not revenue.
 */

type Usage = { charges: number; structures: number; plans: number };

/** What a head is used by, so archiving and deletion know the stakes. */
async function usageByHead(name: string, code: string): Promise<Usage> {
  const [charges] = await db.query(
    "SELECT COUNT(*) AS n FROM fee_charges WHERE fee_head = ? OR head_code = ?",
    [name, code],
  );
  const [structures] = await db.query(
    "SELECT COUNT(*) AS n FROM fee_structures WHERE fee_type = ?",
    [name],
  );
  const [plans] = await db.query(
    "SELECT COUNT(*) AS n FROM fee_plans WHERE fee_head = ? AND is_active = 1",
    [name],
  );
  return {
    charges: Number((charges as { n: number }[])[0]?.n ?? 0),
    structures: Number((structures as { n: number }[])[0]?.n ?? 0),
    plans: Number((plans as { n: number }[])[0]?.n ?? 0),
  };
}

/** Validate the fields the PRD marks required, returning the error or null. */
function validate(body: Record<string, unknown>, refundable: boolean): string {
  if (!text(body.name, 120)) return "The head name is required.";
  if (!text(body.code, 30)) return "The head code is required.";
  if (!text(body.category, 30)) return "The category is required.";
  const recurring = text(body.recurring, 20);
  if (!recurring || !["Recurring", "One-time"].includes(recurring)) {
    return "Choose whether the head charges monthly or once.";
  }
  const accountType = text(body.accountType, 20);
  if (!accountType || !["Revenue", "Liability"].includes(accountType)) {
    return "Choose whether the head books against revenue or a liability.";
  }
  if (!text(body.account, 60)) return "The account mapping is required.";
  if (refundable && accountType !== "Liability") {
    return "A refundable head books against a liability; the money must be held, not earned.";
  }
  return "";
}

/** The full list of heads, in the shape the screen works with. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [rows] = await db.query(
    `SELECT id, name, campus, COALESCE(code, '') AS code, COALESCE(description, '') AS description,
            COALESCE(category, 'Other') AS category, COALESCE(recurring, 'One-time') AS recurring,
            COALESCE(account_type, 'Revenue') AS accountType, COALESCE(account, 'Fee Income') AS account,
            refundable, COALESCE(charge_scope, 'Mandatory') AS chargeScope, late_fee_applicable AS lateFeeApplicable,
            status, COALESCE(DATE_FORMAT(archived_at, '%Y-%m-%d'), '') AS archivedAt,
            COALESCE(archived_by, '') AS archivedBy,
            COALESCE(DATE_FORMAT(created_at, '%Y-%m-%d'), '') AS createdAt, is_demo AS isDemo
       FROM fee_types
      ORDER BY FIELD(status, 'Active', 'Inactive', 'Archived'), name`,
  );

  const heads = [];
  for (const row of rows as {
    id: number;
    name: string;
    campus: string;
    code: string;
    description: string;
    category: string;
    recurring: string;
    accountType: string;
    account: string;
    refundable: number;
    chargeScope: string;
    lateFeeApplicable: number;
    status: string;
    archivedAt: string;
    archivedBy: string;
    createdAt: string;
    isDemo: number;
  }[]) {
    const usage = await usageByHead(row.name, row.code);
    heads.push({
      ...row,
      refundable: Number(row.refundable) === 1,
      lateFeeApplicable: Number(row.lateFeeApplicable) === 1,
      ...usage,
    });
  }

  return NextResponse.json({ heads });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const refundable = body.refundable === true;
    const problem = validate(body, refundable);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const name = text(body.name, 120);
    const code = text(body.code, 30).toUpperCase();
    const campus = text(body.campus, 100) || "Main Campus";

    const [nameClash] = await db.query("SELECT id FROM fee_types WHERE name = ? AND campus = ?", [name, campus]);
    if ((nameClash as unknown[]).length) {
      return NextResponse.json({ error: `${name} already exists on ${campus}.` }, { status: 409 });
    }
    const [codeClash] = await db.query("SELECT id FROM fee_types WHERE code = ? AND campus = ?", [code, campus]);
    if ((codeClash as unknown[]).length) {
      return NextResponse.json({ error: `The code ${code} is already in use on ${campus}.` }, { status: 409 });
    }

    const [result] = await db.query(
      `INSERT INTO fee_types
         (name, campus, code, description, status, category, recurring, account_type, account,
          refundable, charge_scope, late_fee_applicable)
       VALUES (?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        campus,
        code,
        text(body.description, 255),
        text(body.category, 30),
        text(body.recurring, 20),
        text(body.accountType, 20),
        text(body.account, 60),
        refundable ? 1 : 0,
        text(body.chargeScope, 20) || "Mandatory",
        body.lateFeeApplicable === true ? 1 : 0,
      ],
    );
    const id = Number((result as { insertId: number }).insertId);

    return NextResponse.json({
      id,
      message: `${name} (${code}) saved. It is now available in the fee structures.`,
    });
  } catch (error) {
    console.error("Fee head create failed:", error);
    return NextResponse.json({ error: "The fee head could not be saved." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const id = Number(body.id);
    if (!id) return NextResponse.json({ error: "No fee head selected." }, { status: 400 });

    const [existing] = await db.query("SELECT id, name, code, campus, status FROM fee_types WHERE id = ?", [id]);
    const head = (existing as { id: number; name: string; code: string; campus: string; status: string }[])[0];
    if (!head) return NextResponse.json({ error: "That fee head no longer exists." }, { status: 404 });

    const name = text(body.name, 120) || head.name;
    const code = (text(body.code, 30) || head.code).toUpperCase();
    const status = text(body.status, 20) || head.status;
    const refundable = body.refundable === true;
    const problem = validate(body, refundable);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const [nameClash] = await db.query(
      "SELECT id FROM fee_types WHERE name = ? AND campus = ? AND id <> ?",
      [name, head.campus, id],
    );
    if ((nameClash as unknown[]).length) {
      return NextResponse.json({ error: `${name} already exists on ${head.campus}.` }, { status: 409 });
    }
    const [codeClash] = await db.query(
      "SELECT id FROM fee_types WHERE code = ? AND campus = ? AND id <> ?",
      [code, head.campus, id],
    );
    if ((codeClash as unknown[]).length) {
      return NextResponse.json({ error: `The code ${code} is already in use on ${head.campus}.` }, { status: 409 });
    }

    // the fields themselves; a historical charge keeps the label and the
    // code it billed under, so this never touches fee_charges
    await db.query(
      `UPDATE fee_types
          SET name = ?, code = ?, description = ?, category = ?, recurring = ?,
              account_type = ?, account = ?, refundable = ?, charge_scope = ?, late_fee_applicable = ?,
              status = ?
        WHERE id = ?`,
      [
        name,
        code,
        text(body.description, 255),
        text(body.category, 30),
        text(body.recurring, 20),
        text(body.accountType, 20),
        text(body.account, 60),
        refundable ? 1 : 0,
        text(body.chargeScope, 20) || "Mandatory",
        body.lateFeeApplicable === true ? 1 : 0,
        status,
        id,
      ],
    );

    if (status === "Archived" && head.status !== "Archived") {
      await db.query("UPDATE fee_types SET archived_at = NOW(), archived_by = ? WHERE id = ?", [actor, id]);
    }
    if (status !== "Archived" && head.status === "Archived") {
      await db.query("UPDATE fee_types SET archived_at = NULL, archived_by = NULL WHERE id = ?", [id]);
    }

    return NextResponse.json({
      message:
        status === "Archived"
          ? `${name} archived. Its past invoices keep their label and code.`
          : status === "Active" && head.status === "Archived"
            ? `${name} re-activated. Some of its labels may differ from past invoices - those keep the version they billed with.`
            : `${name} updated.`,
    });
  } catch (error) {
    console.error("Fee head update failed:", error);
    return NextResponse.json({ error: "The fee head could not be updated." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "No fee head selected." }, { status: 400 });

    const [existing] = await db.query("SELECT id, name, code, campus FROM fee_types WHERE id = ?", [id]);
    const head = (existing as { id: number; name: string; code: string; campus: string }[])[0];
    if (!head) return NextResponse.json({ error: "That fee head no longer exists." }, { status: 404 });

    const usage = await usageByHead(head.name, head.code);
    const used = usage.charges + usage.structures + usage.plans;
    if (used > 0) {
      return NextResponse.json(
        {
          error: `${head.name} is used by ${usage.charges} charge(s), ${usage.structures} structure line(s) and ${usage.plans} fee plan(s). A used head is archived, not deleted - its historical invoices must keep their label.`,
          used,
        },
        { status: 409 },
      );
    }

    await db.query("DELETE FROM fee_types WHERE id = ?", [id]);
    return NextResponse.json({ message: `${head.name} deleted. It had never been used on a bill.` });
  } catch (error) {
    console.error("Fee head delete failed:", error);
    return NextResponse.json({ error: "The fee head could not be deleted." }, { status: 500 });
  }
}
