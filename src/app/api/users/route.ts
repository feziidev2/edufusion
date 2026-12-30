import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { db } from "@/lib/db";
import { createUserAccount, UserAccountError } from "@/lib/user-account-store";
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
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return NextResponse.json({ error: "Only the main administrator can view the account list." }, { status: 403 });
  }

  try {
    const [rows] = await db.query(
      `SELECT u.id, u.name, u.email, u.role, u.staff_id AS staffId,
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
        staffId: row.staffId ? Number(row.staffId) : null,
        campusCount: Number(row.campus_count),
        campusScope: row.campus_names ? String(row.campus_names) : "All Campuses",
        // An account without stored grants keeps the whole application.
        restricted: Boolean(grant?.restricted),
        modules: grant?.modules ?? [],
      };
    });
    const [staff] = await db.query(`SELECT s.id,s.employee_id AS employeeId,
      TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,COALESCE(s.email,'') AS email,s.campus,
      EXISTS(SELECT 1 FROM users u WHERE u.staff_id=s.id OR (s.email IS NOT NULL AND s.email<>'' AND LOWER(u.email)=LOWER(s.email))) AS hasAccount
      FROM staff s WHERE s.status IN ('Active','Probation','On Leave')
      AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff' AND r.record_id=s.id AND r.restored_at IS NULL)
      ORDER BY s.first_name,s.last_name,s.id`);
    return NextResponse.json({ users, staffOptions: (staff as RowDataPacket[]).map(row=>({...row,id:Number(row.id),hasAccount:Boolean(row.hasAccount)})) }, { headers: { "Cache-Control": "private, no-store" } });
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
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return NextResponse.json({ error: "Only the main administrator can add accounts." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The request could not be read." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({error:"Enter valid account details."},{status:400});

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
          staffId: created.staffId ?? null,
          campusScope: created.campusScope,
          restricted: access.restricted,
          modules: access.modules,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof UserAccountError) return NextResponse.json({error:error.message},{status:error.status});
    const message = error instanceof Error ? error.message : "The account could not be created.";
    const duplicate = /already registered/i.test(message);
    if (!duplicate) console.error("Account creation failed:", message);
    return NextResponse.json({ error: message }, { status: duplicate ? 409 : 500 });
  }
}
