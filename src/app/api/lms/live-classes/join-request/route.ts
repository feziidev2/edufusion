import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyLiveTicket } from "@/lib/live-ticket";

/**
 * A student asks the teacher to let them into the room.
 *
 * The student has no school session, so they send the ticket they received
 * from the join route. The ticket names the class and the student, so the
 * request row is written for that student and that class only.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }

  const ticket = verifyLiveTicket(clean(body.ticket));
  if (!ticket) return json({ error: "Your join pass has expired. Enter the class code again." }, 401);

  const [classes] = await db.query("SELECT id, title, status FROM live_classes WHERE id = ? LIMIT 1", [ticket.classId]);
  const live = (classes as Row[])[0];
  if (!live) return json({ error: "That live class no longer exists." }, 404);
  if (live.status === "Completed" || live.status === "Cancelled") {
    return json({ error: "This class has already finished." }, 409);
  }

  const message = clean(body.message) || "Please let me in.";

  const [existing] = await db.query(
    "SELECT id FROM live_class_requests WHERE class_id = ? AND student_id = ? AND request_type = 'join' AND status = 'Pending' LIMIT 1",
    [ticket.classId, ticket.studentId],
  );
  const pending = (existing as Row[])[0];
  if (pending) return json({ message: "Your request is already waiting for the teacher.", requestId: pending.id });

  const [result] = await db.query(
    `INSERT INTO live_class_requests (class_id, student_id, requested_by, requested_by_role, request_type, message, status)
     VALUES (?, ?, ?, 'student', 'join', ?, 'Pending')`,
    [ticket.classId, ticket.studentId, ticket.name, message],
  );

  return json({
    message: "Request sent to the teacher.",
    requestId: Number((result as { insertId: number }).insertId),
  });
}
