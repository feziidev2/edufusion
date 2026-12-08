import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { createUserAccount } from "@/lib/user-account-store";
import { validateUserInput } from "@/lib/user-account";
import { readAllUserAccess, readUserAccess } from "@/lib/user-access-store";

/**
 * GET /api/users
 *
 * The account list used by the campus editor to assign the users who may work
 * against a campus (`campus_users`). Admin only: it exposes account emails and
 * roles.
 */

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can view the account list." }, { status: 403 });
  }

  try {
    const [rows] = await db.query(
      `SELECT u.id, u.name, u.email, u.role,
              (SELECT COUNT(*) FROM campus_users cu WHERE cu.user_id = u.id) AS campus_count,
              (SELECT GROUP_CONCAT(c.name ORDER BY c.name SEPARATOR ', ')
                 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id
                WHERE cu.user_id = u.id) AS campus_names
       FROM users u ORDER BY u.name`,
    );
    const access = await readAllUserAccess();
    const users = (rows as RowDataPacket[]).map((row) => {
      const id = Number(row.id);
      const grant = access.get(id);
      return {
        id,
        name: String(row.name),
        email: String(row.email),
        role: String(row.role),
        campusCount: Number(row.campus_count),
        campusScope: row.campus_names ? String(row.campus_names) : "All Campuses",
        // An account without stored grants keeps the whole application.
        restricted: Boolean(grant?.restricted),
        modules: grant?.modules ?? [],
      };
    });
    return NextResponse.json({ users }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("User list failed:", error);
    return NextResponse.json({ error: "The account list could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/users
 *
 * Adds a colleague to the school. Admin only: the account carries a name, an
 * email address and a password, and the password is stored hashed — it is
 * never returned to the browser.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can add accounts." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The request could not be read." }, { status: 400 });
  }

  const validated = validateUserInput(body);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 });
  }

  const password = typeof body.password === "string" ? body.password : "";
  try {
    const created = await createUserAccount({ ...validated.value, password });
    const access = await readUserAccess(created.id);
    return NextResponse.json(
      {
        message: `${created.name} can now sign in with ${created.email}.`,
        user: {
          id: created.id,
          name: created.name,
          email: created.email,
          role: created.role,
          campusScope: created.campusScope,
          restricted: access.restricted,
          modules: access.modules,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "The account could not be created.";
    const duplicate = /already registered/i.test(message);
    if (!duplicate) console.error("Account creation failed:", message);
    return NextResponse.json({ error: message }, { status: duplicate ? 409 : 500 });
  }
}
