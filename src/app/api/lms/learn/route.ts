import { NextResponse } from "next/server";
import { db, query } from "@/lib/db";
import { recordLessonProgress } from "@/lib/lms-progress";
import { createLmsTicket, verifyLmsTicket } from "@/lib/lms-ticket";
import type { LmsLesson, LmsLessonType } from "@/lib/lms";

/**
 * Student surface for a course.
 *
 * A student has no school login. They open the course with its course code
 * and their admission number; the register is checked, the enrolment is
 * checked, and a short ticket is handed back. Everything after that — the
 * lesson list, the progress write and the asset download — is answered
 * against that ticket, so a student only ever sees the course they are
 * actually enrolled in.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const date = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));

const stamp = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "Asia/Karachi",
});
const moment = (value: unknown) => {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? "" : stamp.format(parsed).replace(",", "");
};

/** The published lessons of one course, with the state of one learner. */
async function courseLessons(courseId: number, enrollmentId: number) {
  const rows = await query<Row>(
    `SELECT l.id, l.course_id, l.sequence_no, l.title, l.lesson_type, l.content, l.duration_minutes,
            l.release_date, l.status,
            (SELECT COUNT(*) FROM lms_lesson_progress p JOIN lms_enrollments e ON e.id = p.enrollment_id
              WHERE p.lesson_id = l.id AND p.status = 'Completed') AS completed_count,
            (SELECT p.status FROM lms_lesson_progress p
              WHERE p.enrollment_id = ? AND p.lesson_id = l.id) AS learner_state
       FROM lms_lessons l
      WHERE l.course_id = ? AND l.status = 'Published'
      ORDER BY l.sequence_no, l.id`,
    [enrollmentId, courseId],
  );

  return rows.map((row): LmsLesson & { learnerState: string } => ({
    id: Number(row.id),
    courseId: Number(row.course_id),
    sequenceNo: Number(row.sequence_no),
    title: String(row.title),
    lessonType: row.lesson_type as LmsLessonType,
    content: String(row.content || ""),
    durationMinutes: Number(row.duration_minutes || 0),
    releaseDate: date(row.release_date),
    status: row.status as LmsLesson["status"],
    completedCount: Number(row.completed_count || 0),
    learnerState: String(row.learner_state || ""),
  }));
}

/** Everything the student surface needs about one enrolment. */
async function studentPayload(ticket: { courseId: number; studentId: number; name: string }) {
  const course = (await query<Row>(
    `SELECT id, course_code, title, summary, class_name, teacher_name, version, published_at
       FROM lms_courses c WHERE c.id = ? LIMIT 1`,
    [ticket.courseId],
  ))[0];
  if (!course) return null;

  const enrollment = (await query<Row>(
    "SELECT id, status, progress_pct, enrolled_at FROM lms_enrollments WHERE course_id = ? AND student_id = ? LIMIT 1",
    [ticket.courseId, ticket.studentId],
  ))[0];
  if (!enrollment) return null;

  const lessons = await courseLessons(ticket.courseId, Number(enrollment.id));

  const student = (await query<Row>(
    "SELECT full_name, admission_no, grade, section, campus FROM students WHERE id = ? LIMIT 1",
    [ticket.studentId],
  ))[0];

  // The live classes and video calls a learner may join: the ones raised for
  // this course, plus the campus-wide ones that cover their class. A session
  // that belongs to another course or another campus stays hidden.
  const liveRows = await query<Row>(
    `SELECT id, kind, title, subject, teacher_name, status, room_code, starts_at, duration_minutes, course_id
       FROM live_classes
      WHERE status IN ('Scheduled', 'Live')
        AND (course_id = ?
             OR (course_id IS NULL
                 AND (class_name IS NULL OR class_name = '' OR class_name = 'All Classes' OR class_name = ?)
                 AND (campus IS NULL OR campus = '' OR campus = ?)))
      ORDER BY (course_id = ?) DESC, (status = 'Live') DESC, starts_at
      LIMIT 50`,
    [ticket.courseId, String(student?.grade || ""), String(student?.campus || ""), ticket.courseId],
  );

  return {
    ticket: createLmsTicket(ticket.courseId, ticket.studentId, ticket.name),
    student: {
      id: ticket.studentId,
      name: String(student?.full_name || ticket.name),
      admissionNo: String(student?.admission_no || ""),
      className: String(student?.grade || ""),
      sectionName: String(student?.section || ""),
    },
    course: {
      id: Number(course.id),
      courseCode: String(course.course_code),
      title: String(course.title),
      summary: String(course.summary || ""),
      className: String(course.class_name || ""),
      teacherName: String(course.teacher_name || ""),
      version: Number(course.version || 1),
      publishedAt: course.published_at ? String(course.published_at).slice(0, 10) : "",
    },
    enrollment: {
      id: Number(enrollment.id),
      status: String(enrollment.status),
      progressPct: Number(enrollment.progress_pct || 0),
      enrolledAt: String(enrollment.enrolled_at || "").slice(0, 10),
    },
    lessons,
    liveClasses: liveRows.map((row) => ({
      id: Number(row.id),
      kind: String(row.kind),
      title: String(row.title || ""),
      subject: String(row.subject || ""),
      teacherName: String(row.teacher_name || ""),
      status: String(row.status),
      roomCode: String(row.room_code || ""),
      startsAt: moment(row.starts_at),
      durationMinutes: Number(row.duration_minutes || 0),
      courseId: row.course_id === null || row.course_id === undefined ? 0 : Number(row.course_id),
    })),
  };
}

/** Student entry: course code plus admission number. */
async function enter(body: Record<string, unknown>) {
  const code = clean(body.code).toUpperCase();
  const admissionNo = clean(body.admissionNo);
  if (!code) return json({ error: "Enter the course code." }, 400);
  if (!admissionNo) return json({ error: "Enter your admission number." }, 400);

  const course = (await query<Row>(
    "SELECT id, title FROM lms_courses WHERE UPPER(course_code) = ? LIMIT 1",
    [code],
  ))[0];
  if (!course) return json({ error: "That course code does not match any course." }, 404);

  const student = (await query<Row>(
    "SELECT id, full_name, status FROM students WHERE admission_no = ? LIMIT 1",
    [admissionNo],
  ))[0];
  if (!student) return json({ error: "That admission number is not in the register." }, 404);
  if (String(student.status) !== "Active") return json({ error: "This student account is not active." }, 403);

  const enrollment = (await query<Row>(
    "SELECT id, status FROM lms_enrollments WHERE course_id = ? AND student_id = ? LIMIT 1",
    [Number(course.id), Number(student.id)],
  ))[0];
  if (!enrollment) return json({ error: "You are not enrolled in this course. Ask your teacher to enrol you." }, 403);
  if (String(enrollment.status) === "Withdrawn") {
    return json({ error: "Your place in this course was withdrawn. Ask your teacher to enrol you again." }, 403);
  }

  const payload = await studentPayload({
    courseId: Number(course.id),
    studentId: Number(student.id),
    name: String(student.full_name || ""),
  });
  if (!payload) return json({ error: "The course is unavailable." }, 404);
  return json(payload);
}

export async function GET(request: Request) {
  const ticket = verifyLmsTicket(new URL(request.url).searchParams.get("t"));
  if (!ticket) return json({ error: "Your course pass has expired. Enter the course code again." }, 401);
  try {
    const payload = await studentPayload(ticket);
    if (!payload) return json({ error: "The course is unavailable." }, 404);
    return json(payload);
  } catch (error) {
    console.error("Student course read failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The course could not be opened." }, 500);
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }
  const action = clean(body.action) || "enter";

  try {
    if (action === "enter") return await enter(body);

    if (action === "progress") {
      const ticket = verifyLmsTicket(clean(body.ticket));
      if (!ticket) return json({ error: "Your course pass has expired. Enter the course code again." }, 401);
      const lessonId = Number(body.lessonId || 0);
      const status = clean(body.status) as "Started" | "Completed";
      if (!Number.isSafeInteger(lessonId) || lessonId <= 0) return json({ error: "Choose a lesson." }, 400);
      if (!["Started", "Completed"].includes(status)) return json({ error: "Choose a progress state." }, 400);

      const enrollment = (await query<Row>(
        "SELECT id, status FROM lms_enrollments WHERE course_id = ? AND student_id = ? LIMIT 1",
        [ticket.courseId, ticket.studentId],
      ))[0];
      if (!enrollment) return json({ error: "You are not enrolled in this course." }, 403);
      if (String(enrollment.status) === "Withdrawn") {
        return json({ error: "Your place in this course was withdrawn." }, 403);
      }

      const lesson = (await query<Row>(
        "SELECT id, sequence_no, title, status FROM lms_lessons WHERE id = ? AND course_id = ? LIMIT 1",
        [lessonId, ticket.courseId],
      ))[0];
      if (!lesson) return json({ error: "The lesson is unavailable." }, 404);
      if (String(lesson.status) !== "Published") {
        return json({ error: "This lesson is not open yet." }, 409);
      }

      const connection = await db.getConnection();
      try {
        const result = await recordLessonProgress(connection, {
          enrollmentId: Number(enrollment.id),
          courseId: ticket.courseId,
          lessonId,
          status,
        });
        await connection.query(
          "INSERT INTO lms_course_events (course_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [ticket.courseId, `Lesson ${Number(lesson.sequence_no)} ${status.toLowerCase()}`, ticket.name, "Student surface"],
        );
        await connection.commit();
        return json({ ok: true, ...result });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    return json({ error: "Choose a valid course action." }, 400);
  } catch (error) {
    console.error("Student course action failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The course action could not be completed." }, 500);
  }
}
