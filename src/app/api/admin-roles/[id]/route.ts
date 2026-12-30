import { NextResponse } from "next/server";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { roleRecords, setRoleUsers, syncCampusScope, validateRoleInput } from "@/lib/admin-roles";
import { db } from "@/lib/db";

/**
 * /api/admin-roles/[id]
 *
 *   GET    one role with its users and switches.
 *   PUT    update the role, its users and its campus scope.
 *   DELETE archive the role.
 *
 * Archiving keeps the record and removes nothing: the campus grants the role
 * pushed into `campus_users` may be the only reason a user can reach a campus,
 * and revoking them silently would lock people out. The scope note on the page
 * states this.
 */

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function roleId(raw: string | undefined) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const viewer = await getSessionUser();
  if (!viewer) return json({ error: "Sign in to continue." }, 401);
  if (!(await getCampusAccess(viewer)).isMainAdmin) return json({ error: "Only the main administrator can view roles." }, 403);
  const id = roleId((await params).id);
  if (!id) return json({ error: "Choose a valid role." }, 404);

  try {
    const record = (await roleRecords()).find((role) => role.id === id);
    if (!record) return json({ error: "Choose a valid role." }, 404);
    return json({ role: record });
  } catch (error) {
    console.error("Role load failed:", error);
    return json({ error: "The role could not be loaded." }, 500);
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (!(await getCampusAccess(user)).isMainAdmin) return json({ error: "Only the main administrator can manage roles." }, 403);

  const id = roleId((await params).id);
  if (!id) return json({ error: "Choose a valid role." }, 404);

  let raw: Record<string, unknown>;
  try {
    raw = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Send a valid request." }, 400);
  }

  const parsed = validateRoleInput(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const value = parsed.value;

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [clash] = await connection.query("SELECT id, name FROM admin_roles WHERE name = ? AND id <> ?", [value.name, id]);
    if ((clash as RowDataPacket[]).length) {
      await connection.rollback();
      return json({ error: `A role named "${value.name}" already exists.` }, 409);
    }

    const [result] = await connection.query<ResultSetHeader>(
      `UPDATE admin_roles SET name = ?, description = ?, campus_scope = ?, cross_campus_reporting = ?,
         perm_view = ?, perm_create = ?, perm_edit = ?, perm_approve = ?, perm_publish = ?, perm_export = ?,
         perm_reverse = ?, perm_delete = ?, status = ? WHERE id = ?`,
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
        id,
      ],
    );
    if (result.affectedRows !== 1) {
      await connection.rollback();
      return json({ error: "This role changed while you were editing. Refresh and try again." }, 409);
    }

    await setRoleUsers(connection, id, value.userIds);
    const granted = await syncCampusScope(connection, id);
    await connection.commit();
    return json({
      ok: true,
      message: `Role "${value.name}" updated.${granted ? ` Campus grants written: ${granted}.` : ""}`,
    });
  } catch (error) {
    await connection.rollback();
    console.error("Role update failed:", error);
    return json({ error: "The role could not be saved." }, 500);
  } finally {
    connection.release();
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (!(await getCampusAccess(user)).isMainAdmin) return json({ error: "Only the main administrator can manage roles." }, 403);

  const id = roleId((await params).id);
  if (!id) return json({ error: "Choose a valid role." }, 404);

  try {
    const record = (await roleRecords()).find((role) => role.id === id);
    if (!record) return json({ error: "Choose a valid role." }, 404);
    if (record.status === "Archived") return json({ error: `"${record.name}" is already archived.` }, 409);

    const [result] = await db.query<ResultSetHeader>(
      "UPDATE admin_roles SET status = 'Archived' WHERE id = ? AND status = 'Active'",
      [id],
    );
    if (result.affectedRows !== 1) {
      return json({ error: "This role changed while you were working. Refresh and try again." }, 409);
    }
    return json({
      ok: true,
      message: `"${record.name}" archived. Its campus grants stay in place; revoke them on Manage Campuses if needed.`,
    });
  } catch (error) {
    console.error("Role archive failed:", error);
    return json({ error: "The role could not be archived." }, 500);
  }
}
