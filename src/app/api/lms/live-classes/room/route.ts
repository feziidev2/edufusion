import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { verifyLiveTicket } from "@/lib/live-ticket";

/**
 * One live room: the class itself, who is in it, the chat history and the
 * join/answer requests. Students may only open a room of their own class or a
 * room they were invited to.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function GET(request: Request) {
  // The mobile app reads the room (history included) from its own origin.
  return corsResponse(request, await roomInfo(request));
}

async function roomInfo(request: Request) {
  const params = new URL(request.url).searchParams;
  const code = (params.get("code") || "").trim().toUpperCase();
  if (!code) return json({ error: "Enter the class code." }, 400);

  // Staff join with their session; a student joins with the ticket the join
  // route issued after checking their admission number.
  const user = await getSessionUser();
  const ticket = verifyLiveTicket(params.get("ticket"));
  if (!user && !ticket) return json({ error: "Unauthorized" }, 401);

  const campus = campusFromCookie(request);
  const [classes] = await db.query(
    `SELECT lc.*, c.title AS course_title
       FROM live_classes lc LEFT JOIN lms_courses c ON c.id = lc.course_id
      WHERE lc.room_code = ? ${campus ? "AND lc.campus = ?" : ""}
      LIMIT 1`,
    campus ? [code, campus] : [code],
  );
  const live = (classes as Row[])[0];
  if (!live) return json({ error: "That class code does not match any live class." }, 404);

  const classId = Number(live.id);

  const [participants] = await db.query(
    `SELECT id, name, role, user_id, student_id, joined_at
       FROM live_class_participants WHERE class_id = ? AND left_at IS NULL ORDER BY id ASC`,
    [classId],
  );

  const [messages] = await db.query(
    `SELECT id, name, role, body, created_at FROM live_class_messages
      WHERE class_id = ? ORDER BY id ASC LIMIT 200`,
    [classId],
  );

  const [requests] = await db.query(
    `SELECT r.id, r.student_id, r.requested_by, r.requested_by_role, r.request_type, r.message, r.status, r.created_at,
            s.full_name AS student_name
       FROM live_class_requests r LEFT JOIN students s ON s.id = r.student_id
      WHERE r.class_id = ? ORDER BY r.id ASC LIMIT 100`,
    [classId],
  );

  return json({
    class: {
      id: classId,
      kind: String(live.kind || "class"),
      title: String(live.title || ""),
      roomCode: String(live.room_code || ""),
      courseTitle: String(live.course_title || ""),
      className: String(live.class_name || ""),
      subject: String(live.subject || ""),
      teacherName: String(live.teacher_name || ""),
      campus: String(live.campus || ""),
      status: String(live.status || "Scheduled"),
      startsAt: String(live.starts_at || ""),
      durationMinutes: Number(live.duration_minutes || 0),
      meetingLink: String(live.meeting_link || ""),
      notes: String(live.notes || ""),
    },
    participants: (participants as Row[]).map((row) => ({
      id: Number(row.id),
      name: String(row.name || ""),
      role: String(row.role || "student"),
      userId: row.user_id === null ? null : Number(row.user_id),
      studentId: row.student_id === null ? null : Number(row.student_id),
      joinedAt: String(row.joined_at || ""),
    })),
    messages: (messages as Row[]).map((row) => ({
      id: Number(row.id),
      name: String(row.name || ""),
      role: String(row.role || "student"),
      body: String(row.body || ""),
      at: String(row.created_at || ""),
    })),
    requests: (requests as Row[]).map((row) => ({
      id: Number(row.id),
      studentId: row.student_id === null ? null : Number(row.student_id),
      studentName: String(row.student_name || ""),
      requestedBy: String(row.requested_by || ""),
      requestType: String(row.request_type || "join"),
      message: String(row.message || ""),
      status: String(row.status || "Pending"),
      createdAt: String(row.created_at || ""),
    })),
    viewer: {
      role: user ? user.role : "student",
      name: user ? user.name : ticket?.name || "Student",
    },
  });
}
