import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { createCampusPrincipal } from "@/lib/campus-principal";
import { ensureCampusUploadFolder } from "@/lib/campus-storage";
import { campusRecords, setCampusUsers, validateCampusInput } from "@/lib/campuses";
import { db } from "@/lib/db";

/**
 * GET /api/campuses
 *
 * Two payloads in one response, because several pages read this route for the
 * campus names only:
 *
 *   campuses : active campus names, for the switcher and the filter dropdowns.
 *   records  : the full registry (active and archived) with live staff, student
 *              and invoice counts plus the users allowed to work on each campus.
 *   stats    : totals for the summary tiles.
 *
 * POST /api/campuses creates a campus (admin only).
 */

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);

  try {
    const access = await getCampusAccess(user);
    const allRecords = await campusRecords();
    // A campus principal (or a granted staff member) only ever sees their own
    // campuses; the main administrator sees the whole registry.
    const records = access.allowedCampusNames === null
      ? allRecords
      : allRecords.filter((record) => access.allowedCampusNames!.includes(record.name));
    const campuses = records
      .filter((record) => record.status === "Active")
      .sort((first, second) => first.sortOrder - second.sortOrder || first.name.localeCompare(second.name))
      .map((record) => record.name);
    const stats = {
      total: records.length,
      active: records.filter((record) => record.status === "Active").length,
      archived: records.filter((record) => record.status === "Archived").length,
      students: records.reduce((sum, record) => sum + record.studentCount, 0),
      staff: records.reduce((sum, record) => sum + record.staffCount, 0),
      assignedUsers: new Set(records.flatMap((record) => record.allowedUserIds)).size,
    };

    return json({
      canEdit: access.isMainAdmin,
      isCampusPrincipal: access.restricted,
      campusName: access.campusName,
      campuses,
      records,
      stats,
    });
  } catch (error) {
    console.error("Campuses list failed:", error);
    return json({ error: "Campuses could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  const access = await getCampusAccess(user);
  if (!access.isMainAdmin) {
    return json({ error: "Only the main administrator can register a new campus." }, 403);
  }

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
    const [clash] = await connection.query(
      "SELECT id, code, name FROM campuses WHERE code = ? OR name = ?",
      [value.code, value.name],
    );
    if ((clash as RowDataPacket[]).length) {
      await connection.rollback();
      const existing = (clash as RowDataPacket[])[0];
      return json(
        {
          error:
            existing.code === value.code
              ? `Campus code "${value.code}" is already used by "${existing.name}".`
              : `A campus named "${existing.name}" already exists.`,
        },
        409,
      );
    }

    const [result] = await connection.query<ResultSetHeader>(
      `INSERT INTO campuses (code, name, address, timezone, contact_phone, contact_email, principal, status, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      ],
    );
    // Every new campus gets its own principal login: a generated email and
    // password, a users row bound to this campus, and a campus grant.
    const principal = await createCampusPrincipal(connection, {
      campusId: Number(result.insertId),
      campusCode: value.code,
      campusName: value.name,
      principalName: value.principal,
    });
    const allowedUserIds = [...new Set([...value.allowedUserIds, principal.userId])];
    await setCampusUsers(connection, result.insertId, allowedUserIds);
    await connection.commit();
    // Every campus gets its own uploads folder named after it. A filesystem
    // problem must not undo the campus that already exists in the database.
    try {
      await ensureCampusUploadFolder(value.name);
    } catch (error) {
      console.error("Campus upload folder create failed:", error);
    }
    return json(
      {
        ok: true,
        id: result.insertId,
        message: `Campus "${value.name}" created. Principal login ${principal.email} is ready.`,
        principal: {
          name: principal.name,
          email: principal.email,
          password: principal.password,
          campus: value.name,
        },
      },
      201,
    );
  } catch (error) {
    await connection.rollback();
    console.error("Campus create failed:", error);
    return json({ error: "The campus could not be created." }, 500);
  } finally {
    connection.release();
  }
}
