import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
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
    const [active] = await db.query(
      "SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name",
    );
    const records = await campusRecords();
    const stats = {
      total: records.length,
      active: records.filter((record) => record.status === "Active").length,
      archived: records.filter((record) => record.status === "Archived").length,
      students: records.reduce((sum, record) => sum + record.studentCount, 0),
      staff: records.reduce((sum, record) => sum + record.staffCount, 0),
      assignedUsers: new Set(records.flatMap((record) => record.allowedUserIds)).size,
    };

    return json({
      canEdit: user.role === "admin",
      campuses: (active as RowDataPacket[]).map((row) => String(row.name)),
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
  if (user.role !== "admin") return json({ error: "Only administrators can manage campuses." }, 403);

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
    await setCampusUsers(connection, result.insertId, value.allowedUserIds);
    await connection.commit();
    return json({ ok: true, id: result.insertId, message: `Campus "${value.name}" created.` }, 201);
  } catch (error) {
    await connection.rollback();
    console.error("Campus create failed:", error);
    return json({ error: "The campus could not be created." }, 500);
  } finally {
    connection.release();
  }
}
