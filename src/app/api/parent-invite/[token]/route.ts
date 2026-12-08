import { NextResponse } from "next/server";
import { hashSync } from "bcryptjs";
import { db } from "@/lib/db";
import { logAction, text } from "@/lib/parent-accounts";

/**
 * GET  /api/parent-invite/[token] — what the invite is for, before committing.
 * POST /api/parent-invite/[token] — contact verification + password setup.
 *
 * Public by design: the recipient has no session yet. That is safe because the
 * token is single-purpose and grants nothing on its own — it only lets this one
 * guardian set their own password on their own account. It cannot be used to
 * read fees, results or any other child.
 */
export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const value = text(token, 64);
  if (!value) return NextResponse.json({ error: "Invalid invite link." }, { status: 400 });

  try {
    const [rows] = await db.query(
      `SELECT id, full_name AS fullName, email, relationship, status,
              COALESCE(family_code, '') AS familyId, COALESCE(identity_verified, 0) AS identityVerified
         FROM parent_accounts WHERE last_invite_token = ?`,
      [value],
    );
    if (!(rows as unknown[]).length) {
      // Same message whether the token was wrong or already consumed: telling
      // them apart would let anyone test tokens.
      return NextResponse.json({ error: "This invite link is not valid. Ask the school to resend it." }, { status: 404 });
    }
    const row = (rows as Record<string, unknown>[])[0];
    if (row.status === "Active") {
      return NextResponse.json({ error: "This account is already active. Sign in instead." }, { status: 409 });
    }
    if (row.status === "Suspended") {
      return NextResponse.json({ error: "This account is suspended. Please contact the school." }, { status: 403 });
    }

    const [children] = await db.query(
      `SELECT s.full_name AS name, COALESCE(e.class_name, s.grade, '') AS grade, COALESCE(e.section_name, s.section, '') AS section
         FROM parent_student_links l
         JOIN students s ON s.admission_no = l.admission_no
         LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
        WHERE l.parent_id = ? ORDER BY s.full_name`,
      [row.id],
    );

    return NextResponse.json({
      fullName: String(row.fullName ?? ""),
      email: String(row.email ?? ""),
      relationship: String(row.relationship ?? ""),
      familyId: String(row.familyId ?? ""),
      identityVerified: Number(row.identityVerified) === 1,
      children: (children as Record<string, unknown>[]).map((child) => ({
        name: String(child.name ?? ""),
        grade: String(child.grade ?? ""),
        section: String(child.section ?? ""),
      })),
    });
  } catch (error) {
    console.error("Parent invite read failed:", error);
    return NextResponse.json({ error: "This invite link could not be opened." }, { status: 500 });
  }
}

/**
 * POST /api/parent-invite/[token]
 *
 * body: { email, mobile, password }
 *
 * `email` and `mobile` must match the account. That is the contact verification
 * step: a forwarded invite link is not enough on its own, the recipient has to
 * know the contact details on file.
 */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const value = text(token, 64);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  const password = text(body?.password, 100);
  const claimedEmail = text(body?.email, 150).toLowerCase();
  const claimedMobile = text(body?.mobile, 40);

  if (!value) return NextResponse.json({ error: "Invalid invite link." }, { status: 400 });
  if (password.length < 8) {
    return NextResponse.json({ error: "Choose a password of at least 8 characters." }, { status: 400 });
  }

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [rows] = await connection.query(
        `SELECT id, email, COALESCE(phone, '') AS phone, status FROM parent_accounts
          WHERE last_invite_token = ? FOR UPDATE`,
        [value],
      );
      if (!(rows as unknown[]).length) {
        await connection.rollback();
        return NextResponse.json({ error: "This invite link is not valid. Ask the school to resend it." }, { status: 404 });
      }
      const account = (rows as Record<string, unknown>[])[0];
      if (account.status === "Active") {
        await connection.rollback();
        return NextResponse.json({ error: "This account is already active. Sign in instead." }, { status: 409 });
      }
      if (account.status === "Suspended") {
        await connection.rollback();
        return NextResponse.json({ error: "This account is suspended. Please contact the school." }, { status: 403 });
      }

      // Contact verification.
      if (claimedEmail !== String(account.email ?? "").toLowerCase()) {
        await connection.rollback();
        return NextResponse.json({ error: "That email does not match the account on file." }, { status: 400 });
      }
      const onFile = String(account.phone ?? "").replace(/\D/g, "");
      const supplied = claimedMobile.replace(/\D/g, "");
      if (!supplied || !onFile || supplied.slice(-7) !== onFile.slice(-7)) {
        await connection.rollback();
        return NextResponse.json({ error: "That mobile number does not match the account on file." }, { status: 400 });
      }

      // The invite is spent once used: clearing the token stops a leaked link
      // from being replayed later.
      await connection.query(
        `UPDATE parent_accounts
            SET password_hash = ?, status = 'Active', last_invite_token = NULL
          WHERE id = ?`,
        [hashSync(password, 10), account.id],
      );
      await logAction(
        connection,
        Number(account.id),
        "Password Set",
        "Guardian (self-service)",
        "",
        "Contact verified against the number on file and password set via the emailed invite link.",
      );
      await connection.commit();

      return NextResponse.json({ ok: true, email: String(account.email ?? "") });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Parent invite acceptance failed:", error);
    return NextResponse.json({ error: "Your account could not be activated." }, { status: 500 });
  }
}