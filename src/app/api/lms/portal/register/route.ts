import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db, query } from "@/lib/db";
import { setPortalPin } from "@/lib/lms-portal";

/**
 * Staff side of the student portal.
 *
 * The school decides who may use the portal and what their PIN is. This
 * route lists the students with their portal state, hands out a PIN and
 * turns the access on or off again.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** A readable PIN the school can dictate over the counter. */
function makePin() {
  const digits = "23456789";
  let pin = "";
  for (let index = 0; index < 4; index += 1) {
    pin += digits[Math.floor(Math.random() * digits.length)];
  }
  return pin;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin" && user.role !== "staff") {
    return json({ error: "Only staff can open the student portal register." }, 403);
  }

  const params = new URL(request.url).searchParams;
  const search = (params.get("search") || "").trim();

  const where: string[] = ["s.status = 'Active'"];
  const values: (string | number)[] = [];
  if (search) {
    where.push("(s.full_name LIKE ? OR s.admission_no LIKE ?)");
    values.push(`%${search}%`, `%${search}%`);
  }

  const rows = await query<Row>(
    `SELECT s.id, s.full_name, s.admission_no, s.grade, s.section, s.campus,
            a.id AS account_id, a.status AS portal_status, a.pin_hint, a.last_login_at,
            (SELECT COUNT(*) FROM lms_enrollments e
              WHERE e.student_id = s.id AND e.status <> 'Withdrawn') AS courses
       FROM students s
       LEFT JOIN student_portal_accounts a ON a.student_id = s.id
      WHERE ${where.join(" AND ")}
      ORDER BY s.full_name ASC
      LIMIT 400`,
    values,
  );

  const logRows = await query<Row>(
    `SELECT l.id, l.admission_no, l.outcome, l.ip_address, l.created_at
       FROM student_portal_logins l ORDER BY l.id DESC LIMIT 25`,
  );

  return json({
    students: rows.map((row) => ({
      id: Number(row.id),
      name: String(row.full_name || ""),
      admissionNo: String(row.admission_no || ""),
      className: String(row.grade || ""),
      sectionName: String(row.section || ""),
      campus: String(row.campus || ""),
      courses: Number(row.courses || 0),
      hasAccount: row.account_id !== null && row.account_id !== undefined,
      portalStatus: String(row.portal_status || ""),
      pinHint: String(row.pin_hint || ""),
      lastLoginAt: row.last_login_at ? String(row.last_login_at).slice(0, 16) : "",
    })),
    logins: logRows.map((row) => ({
      id: Number(row.id),
      admissionNo: String(row.admission_no || ""),
      outcome: String(row.outcome || ""),
      ipAddress: String(row.ip_address || ""),
      at: String(row.created_at || "").slice(0, 16),
    })),
  });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (user.role !== "admin" && user.role !== "staff") {
    return json({ error: "Only staff can manage the student portal." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }
  const action = clean(body.action);

  try {
    if (action === "set-pin") {
      const studentId = Number(body.studentId || 0);
      if (!Number.isInteger(studentId) || studentId <= 0) return json({ error: "Choose a student." }, 400);
      const pin = clean(body.pin) || makePin();
      if (!/^\d{4,12}$/.test(pin)) return json({ error: "A PIN is 4 to 12 digits." }, 400);

      const [students] = await db.query("SELECT id FROM students WHERE id = ? LIMIT 1", [studentId]);
      if (!(students as Row[]).length) return json({ error: "The student is unavailable." }, 404);

      await setPortalPin(studentId, pin, user.name || user.email);
      return json({ ok: true, pin });
    }

    if (action === "set-status") {
      const studentId = Number(body.studentId || 0);
      const status = clean(body.status);
      if (!Number.isInteger(studentId) || studentId <= 0) return json({ error: "Choose a student." }, 400);
      if (!["Active", "Disabled"].includes(status)) return json({ error: "Choose a valid status." }, 400);

      const [rows] = await db.query("SELECT id FROM student_portal_accounts WHERE student_id = ? LIMIT 1", [studentId]);
      if (!(rows as Row[]).length) {
        return json({ error: "This student has no portal account yet. Set a PIN first." }, 409);
      }
      await db.query("UPDATE student_portal_accounts SET status = ? WHERE student_id = ?", [status, studentId]);
      return json({ ok: true });
    }

    if (action === "reset-lock") {
      const studentId = Number(body.studentId || 0);
      if (!Number.isInteger(studentId) || studentId <= 0) return json({ error: "Choose a student." }, 400);
      await db.query(
        "UPDATE student_portal_accounts SET failed_login_attempts = 0, locked_until = NULL WHERE student_id = ?",
        [studentId],
      );
      return json({ ok: true });
    }

    return json({ error: "Choose a valid portal action." }, 400);
  } catch (error) {
    console.error("Student portal action failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The portal action could not be completed." }, 500);
  }
}
