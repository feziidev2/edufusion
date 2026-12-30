import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { campusById, campusDependencies, campusDeleteBlockers, setCampusUsers, validateCampusInput } from "@/lib/campuses";
import { removeCampusUploadFolderIfEmpty, renameCampusUploadFolder } from "@/lib/campus-storage";
import { db } from "@/lib/db";

/**
 * /api/campuses/[id]
 *
 *   GET    one campus with its coverage numbers.
 *   PUT    update the campus and the users allowed to work on it.
 *   DELETE archive the campus; with ?permanent=1 delete it for good when no
 *          record points at it any more.
 *
 * Archiving keeps the record: other tables reference a campus by name, so a
 * hard delete would strand its history. When staff, students or invoices still
 * point at the campus, the first call answers 409 with the checklist and the
 * admin confirms with ?confirm=1.
 *
 * Renaming is blocked while records point at the current name: those tables
 * store the campus as free text, so renaming only the registry would silently
 * detach every record from its campus.
 */

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function campusId(raw: string | undefined) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

function toCount(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getSessionUser())) return json({ error: "Sign in to continue." }, 401);
  const id = campusId((await params).id);
  if (!id) return json({ error: "Choose a valid campus." }, 404);

  try {
    const access = await getCampusAccess(await getSessionUser());
    const record = await campusById(id);
    if (!record) return json({ error: "Choose a valid campus." }, 404);
    if (access.allowedCampusNames !== null && !access.allowedCampusNames.includes(record.name)) {
      return json({ error: "You can only open your own campus." }, 403);
    }
    return json({ campus: record });
  } catch (error) {
    console.error("Campus load failed:", error);
    return json({ error: "The campus could not be loaded." }, 500);
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  const access = await getCampusAccess(user);
  if (!access.isMainAdmin) return json({ error: "Only the main administrator can change or archive a campus." }, 403);

  const id = campusId((await params).id);
  if (!id) return json({ error: "Choose a valid campus." }, 404);

  let raw: Record<string, unknown>;
  try {
    raw = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Send a valid request." }, 400);
  }

  const parsed = validateCampusInput(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const value = parsed.value;

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [existingRows] = await connection.query(
      "SELECT id, name, principal_user_id FROM campuses WHERE id = ?",
      [id],
    );
    const existing = (existingRows as RowDataPacket[])[0];
    if (!existing) {
      await connection.rollback();
      return json({ error: "Choose a valid campus." }, 404);
    }

    const currentName = String(existing.name);
    if (value.name !== currentName) {
      const [clash] = await connection.query(
        "SELECT id, name FROM campuses WHERE (code = ? OR name = ?) AND id <> ?",
        [value.code, value.name, id],
      );
      if ((clash as RowDataPacket[]).length) {
        await connection.rollback();
        const clashRow = (clash as RowDataPacket[])[0];
        return json({ error: `A campus with that code or name already exists ("${clashRow.name}").` }, 409);
      }

      const dependencies = await campusDependencies(currentName);
      const total = dependencies.staff + dependencies.students + dependencies.openInvoices;
      if (total > 0) {
        await connection.rollback();
        return json(
          {
            error: `The campus cannot be renamed yet: ${dependencies.staff} staff, ${dependencies.students} active enrollments and ${dependencies.openInvoices} open invoices are recorded under "${currentName}". Move those records first, then rename.`,
          },
          409,
        );
      }
    } else {
      const [clash] = await connection.query(
        "SELECT id, name FROM campuses WHERE code = ? AND id <> ?",
        [value.code, id],
      );
      if ((clash as RowDataPacket[]).length) {
        await connection.rollback();
        return json({ error: `Campus code "${value.code}" is already used by "${(clash as RowDataPacket[])[0].name}".` }, 409);
      }
    }

    const [result] = await connection.query<ResultSetHeader>(
      `UPDATE campuses SET code = ?, name = ?, address = ?, timezone = ?, contact_phone = ?, contact_email = ?,
         principal = ?, status = ?, sort_order = ? WHERE id = ?`,
      [
        value.code,
        value.name,
        value.address,
        value.timezone,
        value.contactPhone || null,
        value.contactEmail || null,
        value.principal || null,
        value.status,
        value.sortOrder,
        id,
      ],
    );
    if (result.affectedRows !== 1) {
      await connection.rollback();
      return json({ error: "The campus could not be saved. Refresh and try again." }, 409);
    }

    // Keep the campus principal's grant even if the checkbox was cleared.
    const principalUserId = existing.principal_user_id ? Number(existing.principal_user_id) : null;
    const allowedUserIds = principalUserId
      ? [...new Set([...value.allowedUserIds, principalUserId])]
      : value.allowedUserIds;
    await setCampusUsers(connection, id, allowedUserIds);
    await connection.commit();
    if (value.name !== currentName) {
      try {
        await renameCampusUploadFolder(currentName, value.name);
      } catch (error) {
        console.error("Campus upload folder rename failed:", error);
      }
    }
    return json({ ok: true, message: `Campus "${value.name}" updated.` });
  } catch (error) {
    await connection.rollback();
    console.error("Campus update failed:", error);
    return json({ error: "The campus could not be saved." }, 500);
  } finally {
    connection.release();
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  const access = await getCampusAccess(user);
  if (!access.isMainAdmin) return json({ error: "Only the main administrator can archive a campus." }, 403);

  const id = campusId((await params).id);
  if (!id) return json({ error: "Choose a valid campus." }, 404);
  const url = new URL(request.url);
  const confirmed = url.searchParams.get("confirm") === "1";
  const permanent = url.searchParams.get("permanent") === "1";

  try {
    const record = await campusById(id);
    if (!record) return json({ error: "Choose a valid campus." }, 404);

    // Permanent delete: only an empty campus can go. Anything still pointing
    // at the campus by name blocks the delete and points the admin to Archive.
    if (permanent) {
      const blockers = await campusDeleteBlockers(record.name);
      if (blockers.length) {
        const total = blockers.reduce((sum, blocker) => sum + blocker.count, 0);
        const sample = blockers
          .slice(0, 4)
          .map((blocker) => `${blocker.count} in ${blocker.table}`)
          .join(", ");
        return json(
          {
            error: `"${record.name}" cannot be deleted: ${total} record(s) still reference it (${sample}${blockers.length > 4 ? ", …" : ""}). Archive it instead to keep the history, or move those records first.`,
            blockers,
          },
          409,
        );
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("DELETE FROM campus_users WHERE campus_id = ?", [id]);

        // Remove the campus principal login. If the account is still used
        // elsewhere (another campus grant, a class teacher, a task) keep the
        // account and simply detach it from the deleted campus.
        if (record.principalUserId) {
          const principalId = record.principalUserId;
          await connection.query("UPDATE users SET campus_id = NULL WHERE id = ? AND campus_id = ?", [principalId, id]);
          const [otherGrants] = await connection.query(
            "SELECT COUNT(*) AS total FROM campus_users WHERE user_id = ?",
            [principalId],
          );
          if (!toCount((otherGrants as RowDataPacket[])[0]?.total)) {
            await connection.query("DELETE FROM admin_role_users WHERE user_id = ?", [principalId]);
            await connection.query("DELETE FROM user_module_access WHERE user_id = ?", [principalId]);
            try {
              await connection.query("DELETE FROM users WHERE id = ?", [principalId]);
              await connection.query("DELETE FROM login_events WHERE user_id = ?", [principalId]);
            } catch {
              // Still referenced by a class, task or note: keep the account.
            }
          }
        }

        const [deleted] = await connection.query<ResultSetHeader>("DELETE FROM campuses WHERE id = ?", [id]);
        if (deleted.affectedRows !== 1) {
          await connection.rollback();
          return json({ error: "This campus changed while you were working. Refresh and try again." }, 409);
        }
        await connection.commit();
        await removeCampusUploadFolderIfEmpty(record.name);
        return json({ ok: true, message: `"${record.name}" permanently deleted.` });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    if (record.status === "Archived") return json({ error: `"${record.name}" is already archived.` }, 409);

    const dependencies = await campusDependencies(record.name);
    const total = dependencies.staff + dependencies.students + dependencies.openInvoices;
    if (total > 0 && !confirmed) {
      return json(
        {
          error: `Archiving "${record.name}" affects ${dependencies.staff} staff, ${dependencies.students} active enrollments and ${dependencies.openInvoices} open invoices.`,
          needsConfirmation: true,
          checklist: dependencies,
        },
        409,
      );
    }

    const [result] = await db.query<ResultSetHeader>(
      "UPDATE campuses SET status = 'Archived' WHERE id = ? AND status = 'Active'",
      [id],
    );
    if (result.affectedRows !== 1) {
      return json({ error: "This campus changed while you were working. Refresh and try again." }, 409);
    }
    return json({
      ok: true,
      message: `"${record.name}" archived. Historical records are retained.`,
      checklist: dependencies,
    });
  } catch (error) {
    console.error("Campus archive failed:", error);
    return json({ error: "The campus could not be archived." }, 500);
  }
}
