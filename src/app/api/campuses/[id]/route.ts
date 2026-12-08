import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { campusById, campusDependencies, setCampusUsers, validateCampusInput } from "@/lib/campuses";
import { db } from "@/lib/db";

/**
 * /api/campuses/[id]
 *
 *   GET    one campus with its coverage numbers.
 *   PUT    update the campus and the users allowed to work on it.
 *   DELETE archive the campus.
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

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getSessionUser())) return json({ error: "Sign in to continue." }, 401);
  const id = campusId((await params).id);
  if (!id) return json({ error: "Choose a valid campus." }, 404);

  try {
    const record = await campusById(id);
    if (!record) return json({ error: "Choose a valid campus." }, 404);
    return json({ campus: record });
  } catch (error) {
    console.error("Campus load failed:", error);
    return json({ error: "The campus could not be loaded." }, 500);
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "admin") return json({ error: "Only administrators can manage campuses." }, 403);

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
      "SELECT id, name FROM campuses WHERE id = ?",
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

    await setCampusUsers(connection, id, value.allowedUserIds);
    await connection.commit();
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
  if (user.role !== "admin") return json({ error: "Only administrators can manage campuses." }, 403);

  const id = campusId((await params).id);
  if (!id) return json({ error: "Choose a valid campus." }, 404);
  const confirmed = new URL(request.url).searchParams.get("confirm") === "1";

  try {
    const record = await campusById(id);
    if (!record) return json({ error: "Choose a valid campus." }, 404);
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
