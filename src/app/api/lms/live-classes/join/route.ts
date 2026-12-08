import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";
import { createLiveTicket } from "@/lib/live-ticket";

/**
 * Public join for a student.
 *
 * A student has no school login, so they join with the class code and their
 * admission number. The code is only the address of the room; the admission
 * number is checked against the register and the student must belong to the
 * class that is being taught (or hold an invitation for it).
 */

type Row = Record<string, unknown>;



export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await joinRoom(request));
}

async function joinRoom(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The request could not be read." }, { status: 400 });
  }

  const code = String(body.code ?? "").trim().toUpperCase();
  const admissionNo = String(body.admissionNo ?? "").trim();
  const name = String(body.name ?? "").trim().slice(0, 80);

  if (!code || !admissionNo) {
    return NextResponse.json({ error: "Enter the class code and your admission number." }, { status: 400 });
  }

  const [classes] = await db.query(
    "SELECT id, kind, title, class_name, teacher_name, subject, status, room_code FROM live_classes WHERE room_code = ? LIMIT 1",
    [code],
  );
  const live = (classes as Row[])[0];
  if (!live) return NextResponse.json({ error: "That class code does not match any live class." }, { status: 404 });

  const [students] = await db.query(
    `SELECT s.id, s.admission_no, s.full_name, s.grade, s.section, s.status,
            (SELECT e.class_name FROM student_enrollments e
              WHERE e.admission_no = s.admission_no AND e.status = 'Active'
              ORDER BY e.id DESC LIMIT 1) AS enrolled_class
       FROM students s WHERE s.admission_no = ? LIMIT 1`,
    [admissionNo],
  );
  const student = (students as Row[])[0];
  if (!student) return NextResponse.json({ error: "That admission number is not in the register." }, { status: 404 });
  if (String(student.status) !== "Active") {
    return NextResponse.json({ error: "This student account is not active." }, { status: 403 });
  }

  const studentName = String(student.full_name || "");
  const className = String(student.enrolled_class || student.grade || "");
  const taughtClass = String(live.class_name || "");

  // Allowed when the class is for the student's own class, or the whole
  // school is invited, or the student holds an invitation for this class.
  const invited = await db.query(
    "SELECT id FROM live_class_requests WHERE class_id = ? AND student_id = ? LIMIT 1",
    [Number(live.id), Number(student.id)],
  );
  const invitedRows = invited[0] as Row[];
  if (taughtClass && taughtClass !== "All Classes" && taughtClass !== className && !invitedRows.length) {
    return NextResponse.json({ error: "This live class is not for your class." }, { status: 403 });
  }

  return NextResponse.json({
    ticket: createLiveTicket(Number(live.id), Number(student.id), name || studentName),
    studentId: Number(student.id),
    name: name || studentName,
    registerName: studentName,
    className,
    sectionName: String(student.section_name || ""),
    class: {
      id: Number(live.id),
      kind: String(live.kind || "class"),
      title: String(live.title || ""),
      roomCode: String(live.room_code || ""),
      className: taughtClass,
      subject: String(live.subject || ""),
      teacherName: String(live.teacher_name || ""),
      status: String(live.status || "Scheduled"),
    },
  });
}
