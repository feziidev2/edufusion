import { NextResponse } from "next/server";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { roleRecords, setRoleUsers, syncCampusScope, validateRoleInput, PERMISSION_KEYS } from "@/lib/admin-roles";
import { db } from "@/lib/db";

/**
 * /api/admin-roles
 *
 *   GET  the role registry with users, permission switches and summary stats,
 *        plus the account list and active campuses for the editor.
 *  POST  create a role (admin only).
 */

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return json({ error: "Only the main administrator can view role management." }, 403);
  }

  try {
    const records = await roleRecords();
    const [campusRows] = await db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY name");
    const [userRows] = await db.query("SELECT id, name, email, role FROM users ORDER BY name");

    const stats = {
      total: records.length,
      active: records.filter((record) => record.status === "Active").length,
      crossCampus: records.filter((record) => record.crossCampusReporting && record.status === "Active").length,
      coveredUsers: new Set(records.filter((record) => record.status === "Active").flatMap((record) => record.userIds)).size,
    };

    return json({
      canEdit: user.role === "admin",
      role: user.role,
      permissionKeys: PERMISSION_KEYS,
      records,
      stats,
      campuses: (campusRows as RowDataPacket[]).map((row) => String(row.name)),
      users: (userRows as RowDataPacket[]).map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        email: String(row.email),
        role: String(row.role),
      })),
    });
  } catch (error) {
    console.error("Admin roles load failed:", error);
    return json({ error: "Admin roles could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (!(await getCampusAccess(user)).isMainAdmin) return json({ error: "Only the main administrator can manage roles." }, 403);

  let raw: Record<string, unknown>;
  try {
    raw = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Send a valid request." }, 400);
  }

  const parsed = validateRoleInput(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const value = parsed.value;

  const actor = user.name || user.email;
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [clash] = await connection.query("SELECT id, name FROM admin_roles WHERE name = ?", [value.name]);
    if ((clash as RowDataPacket[]).length) {
      await connection.rollback();
      return json({ error: `A role named "${value.name}" already exists.` }, 409);
    }

    const [result] = await connection.query<ResultSetHeader>(
      `INSERT INTO admin_roles
         (name, description, campus_scope, cross_campus_reporting,
          perm_view, perm_create, perm_edit, perm_approve, perm_publish, perm_export, perm_reverse, perm_delete,
          status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        value.name,
        value.description,
        value.campusScope,
        value.crossCampusReporting ? 1 : 0,
        value.permissions.view ? 1 : 0,
        value.permissions.create ? 1 : 0,
        value.permissions.edit ? 1 : 0,
        value.permissions.approve ? 1 : 0,
        value.permissions.publish ? 1 : 0,
        value.permissions.export ? 1 : 0,
        value.permissions.reverse ? 1 : 0,
        value.permissions.delete ? 1 : 0,
        value.status,
        actor,
      ],
    );
    await setRoleUsers(connection, result.insertId, value.userIds);
    const granted = await syncCampusScope(connection, result.insertId);
    await connection.commit();
    return json(
      {
        ok: true,
        id: result.insertId,
        message: `Role "${value.name}" created.${granted ? ` Campus grants written: ${granted}.` : ""}`,
      },
      201,
    );
  } catch (error) {
    await connection.rollback();
    console.error("Role create failed:", error);
    return json({ error: "The role could not be created." }, 500);
  } finally {
    connection.release();
  }
}
