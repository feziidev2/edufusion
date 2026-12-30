import { NextResponse } from "next/server";
import { getSessionUserFrom } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";

/**
 * Students of one class — the teacher picks from this list to send a request
 * to (join invite or a question to answer).
 *
 * A course-linked session takes its people from the course instead: the
 * learners the teacher actually enrolled in that course.
 */

type Row = Record<string, unknown>;

const shape = (rows: Row[]) => rows.map((row) => ({
  id: Number(row.id),
  admissionNo: String(row.admission_no || ""),
  name: String(row.full_name || ""),
  className: String(row.class_name || ""),
  sectionName: String(row.section_name || ""),
}));

async function listStudents(request: Request) {
  const user = await getSessionUserFrom(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const className = (params.get("class") || "").trim();
  const courseId = Number(params.get("course") || 0);

  if (Number.isInteger(courseId) && courseId > 0) {
    const [rows] = await db.query(
      `SELECT s.id, s.admission_no, s.full_name, e.class_name, e.section_name
         FROM lms_enrollments le
         JOIN students s ON s.id = le.student_id
         LEFT JOIN student_enrollments e
                ON e.admission_no = s.admission_no AND e.status = 'Active'
        WHERE le.course_id = ? AND le.status <> 'Withdrawn' AND s.status = 'Active'
        ORDER BY s.full_name ASC
        LIMIT 400`,
      [courseId],
    );
    return NextResponse.json({ students: shape(rows as Row[]) });
  }

  const where: string[] = ["s.status = 'Active'"];
  const values: unknown[] = [];
  if (className) {
    where.push("e.class_name = ?");
    values.push(className);
  }

  const [rows] = await db.query(
    `SELECT s.id, s.admission_no, s.full_name, e.class_name, e.section_name
       FROM student_enrollments e
       JOIN students s ON s.admission_no = e.admission_no
      WHERE ${where.join(" AND ")} AND e.status = 'Active'
      ORDER BY e.class_name ASC, e.section_name ASC, s.full_name ASC
      LIMIT 400`,
    values,
  );

  return NextResponse.json({ students: shape(rows as Row[]) });
}

async function readLive(request: Request) {
  return corsResponse(request, await listStudents(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function GET(request: Request) { return corsResponse(request,await readLive(request)); }
