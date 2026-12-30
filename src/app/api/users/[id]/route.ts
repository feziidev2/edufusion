import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { db } from "@/lib/db";
import { normaliseModuleKeys } from "@/lib/access-modules";
import { readUserAccess, saveUserAccess } from "@/lib/user-access-store";
import { updateUserPassword, updateLinkedUserEmail, UserAccountError } from "@/lib/user-account-store";
import { MIN_PASSWORD_LENGTH } from "@/lib/user-account";

/**
 * PATCH /api/users/[id]
 *
 * Re-edits an account: the name, the access level and — the reason this
 * screen exists — the modules the account may open. Admin only.
 *
 * A posted `modules` list replaces the stored grants, so an account that was
 * given the whole school can be narrowed down and widened again.
 */

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return NextResponse.json({ error: "Only the main administrator can change an account." }, { status: 403 });
  }

  const { id } = await context.params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: "That account does not exist." }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The request could not be read." }, { status: 400 });
  }

  try {
    const [rows] = await db.query("SELECT id, name, email, role FROM users WHERE id = ? LIMIT 1", [userId]);
    const account = (rows as { id: number; name: string; email: string; role: string }[])[0];
    if (!account) return NextResponse.json({ error: "That account does not exist." }, { status: 404 });

    const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
    if (body.name !== undefined && !name) {
      return NextResponse.json({ error: "Enter the name of the person." }, { status: 400 });
    }
    const role = body.role === "staff" ? "staff" : body.role === "admin" ? "admin" : null;
    if (body.role !== undefined && !role) {
      return NextResponse.json({ error: "Choose the access level for this account." }, { status: 400 });
    }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 150) : "";
    if (body.email !== undefined) {
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: "That email address does not look right." }, { status: 400 });
      }
      const [taken] = await db.query("SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1", [email, userId]);
      if ((taken as unknown[]).length) {
        return NextResponse.json({ error: "That email address is already registered." }, { status: 409 });
      }
    }

    if (name) await db.query("UPDATE users SET name = ? WHERE id = ?", [name, userId]);
    if (email) await updateLinkedUserEmail(userId, email);
    if (role) await db.query("UPDATE users SET role = ? WHERE id = ?", [role, userId]);

    // A new password for the account: stored hashed, never sent back.
    let passwordChanged = false;
    if (body.password !== undefined) {
      const password = typeof body.password === "string" ? body.password : "";
      if (password.length < MIN_PASSWORD_LENGTH) {
        return NextResponse.json({ error: `The password needs at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
      }
      await updateUserPassword(userId, password);
      passwordChanged = true;
    }

    // The campus grant of the account: "All Campuses" removes the restriction.
    let campusScope: string | null = null;
    if (typeof body.campusScope === "string") {
      campusScope = body.campusScope.trim().slice(0, 120) || "All Campuses";
      await db.query("DELETE FROM campus_users WHERE user_id = ?", [userId]);
      if (campusScope !== "All Campuses") {
        const [campuses] = await db.query("SELECT id FROM campuses WHERE name = ? AND status = 'Active' LIMIT 1", [campusScope]);
        const campus = (campuses as { id: number }[])[0];
        if (!campus) {
          return NextResponse.json({ error: "That campus does not exist." }, { status: 400 });
        }
        await db.query("INSERT IGNORE INTO campus_users (campus_id, user_id) VALUES (?, ?)", [Number(campus.id), userId]);
      }
    }

    // A posted list replaces the stored grants; no list leaves them untouched.
    let modules: string[] | null = null;
    if (Array.isArray(body.modules)) {
      modules = normaliseModuleKeys(body.modules);
      await saveUserAccess(userId, modules);
    }

    const access = await readUserAccess(userId);
    return NextResponse.json({
      message: passwordChanged
        ? `The password of ${name || account.name} has been changed.`
        : `${name || account.name} has been updated.`,
      user: {
        id: userId,
        name: name || account.name,
        email: email || account.email,
        role: role || account.role,
        campusScope: campusScope ?? null,
        restricted: access.restricted,
        modules: access.modules,
      },
    });
  } catch (error) {
    if (error instanceof UserAccountError) return NextResponse.json({error:error.message},{status:error.status});
    console.error("Account update failed:", error);
    return NextResponse.json({ error: "The account could not be updated." }, { status: 500 });
  }
}
