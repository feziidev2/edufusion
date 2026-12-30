import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { LOGIN_ALLOWED, readPermissions, type ChildPermissions } from "@/lib/parent-accounts";

/**
 * GET /api/guardian-access
 *
 * What one guardian is allowed to see, and nothing else.
 *
 * The permission check lives here in SQL rather than in the guardian screen.
 * A screen that merely hides a tab is not a restriction — the same data is one
 * request away. Every query below is gated on a row in parent_child_permissions
 * belonging to *this* guardian, so an invoice for an unlinked or unpermitted
 * child is never returned, only the count of children that were hidden.
 *
 * Query: ?parentId=123
 *   - Omitted, or the caller is a parent: resolves to the caller's own account.
 *   - Set, and the caller is staff: a read-only preview of that guardian's
 *     view. Staff cannot read the invoices through this route as their own, so
 *     this only shows what the guardian would see.
 */
export async function GET(request: Request) {
  return corsResponse(request, await readGuardianAccess(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function readGuardianAccess(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const requestedId = Number(url.searchParams.get("parentId") || 0);

  try {
    let parentId = 0;
    let previewing = false;

    if (user.role === "parent") {
      parentId = user.id;
    } else if (Number.isInteger(requestedId) && requestedId > 0) {
      parentId = requestedId;
      previewing = true;
    } else {
      return NextResponse.json({ error: "A guardian account id is required for a staff preview." }, { status: 400 });
    }

    const [accounts] = await db.query(
      `SELECT id, full_name AS fullName, email, status, COALESCE(family_code, '') AS familyId
         FROM parent_accounts WHERE id = ?`,
      [parentId],
    );
    if (!(accounts as unknown[]).length) {
      return NextResponse.json({ error: "Guardian account not found." }, { status: 404 });
    }
    const account = (accounts as Record<string, unknown>[])[0];
    const status = String(account.status ?? "");

    // A suspended account has no access even to its own permissions view.
    const blocked = status === "Suspended" || (user.role === "parent" && !LOGIN_ALLOWED.includes(status));
    if (blocked) {
      return NextResponse.json(
        { error: status === "Suspended" ? "This account is suspended." : `Your account is ${status}. It cannot sign in yet.` },
        { status: 403 },
      );
    }

    // Children come back with their permissions attached; the LEFT JOIN means a
    // link with no permission row still appears, but with nothing allowed.
    const [children] = await db.query(
      `SELECT s.admission_no AS admissionNo, s.full_name AS name, s.status,
              COALESCE(e.class_name, s.grade, '') AS className,
              COALESCE(e.section_name, s.section, '') AS section,
              p.can_view_fees AS can_view_fees, p.can_view_results AS can_view_results,
              p.can_view_attendance AS can_view_attendance, p.can_view_documents AS can_view_documents,
              p.note AS perm_note
         FROM parent_student_links l
         JOIN students s ON s.admission_no = l.admission_no
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
         LEFT JOIN parent_child_permissions p ON p.parent_id = l.parent_id AND p.admission_no = l.admission_no
        WHERE l.parent_id = ?
        ORDER BY s.full_name`,
      [parentId],
    );

    const mapped = (children as Record<string, unknown>[]).map((child) => {
      const admissionNo = String(child.admissionNo ?? "");
      const permissions: ChildPermissions = readPermissions(child);
      return {
        admissionNo,
        name: String(child.name ?? ""),
        className: String(child.className ?? ""),
        section: String(child.section ?? ""),
        status: String(child.status ?? ""),
        permissions,
      };
    });

    // Invoices only for children whose guardian has the fees permission.
    const feeChildren = mapped.filter((child) => child.permissions.canViewFees);
    const invoices = feeChildren.length
      ? await db.query(
          `SELECT invoice_no AS invoiceNo, admission_no AS admissionNo, student_name AS studentName,
                  class_name AS className, session_name AS sessionName,
                  DATE_FORMAT(issue_date, '%Y-%m-%d') AS issueDate,
                  DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate,
                  total, paid_amount AS paidAmount, status
             FROM fee_invoices
            WHERE admission_no IN (${feeChildren.map(() => "?").join(",")})
            ORDER BY issue_date DESC, id DESC
            LIMIT 500`,
          feeChildren.map((child) => child.admissionNo),
        )
      : [];

    const hidden = mapped.filter((child) => !child.permissions.canViewFees).map((child) => child.admissionNo);

    return NextResponse.json({
      guardian: {
        id: Number(account.id),
        fullName: String(account.fullName ?? ""),
        email: String(account.email ?? ""),
        status,
        familyId: String(account.familyId ?? ""),
      },
      previewing,
      children: mapped,
      invoices,
      // Results are permission-gated the same way, but no results table exists
      // in this schema yet. Reported as unavailable rather than as an empty
      // result set, which would read as "your child failed everything".
      results: [] as unknown[],
      resultsAvailable: false,
      hiddenFromFees: hidden,
      counts: {
        children: mapped.length,
        invoices: (invoices as unknown[]).length,
      },
    });
  } catch (error) {
    console.error("Guardian access failed:", error);
    return NextResponse.json({ error: "Your account details could not be loaded." }, { status: 500 });
  }
}
