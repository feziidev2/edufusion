import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db, query } from "@/lib/db";
import { recordLessonProgress } from "@/lib/lms-progress";
import {
  portalCourses, portalLessons, portalLive, portalPayload, portalStudent, setOwnPin, signInToPortal,
} from "@/lib/lms-portal";
import { createPortalPass, verifyPortalPass } from "@/lib/lms-portal-pass";
import { portalAttendance, portalExams, portalFees } from "@/lib/lms-portal-money";

/**
 * The student portal API.
 *
 * A student signs in with their admission number and PIN, and every later
 * call carries the pass that sign-in hands back. The pass names one student,
 * so the portal only ever answers with that student's own courses, lessons
 * and live sessions.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store", ...extra } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const clientIp = (request: Request) => {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip") || "";
};

/** The enrolment of one student in one course. */
async function enrollmentOf(courseId: number, studentId: number) {
  const rows = await query<Row>(
    "SELECT id, status, progress_pct FROM lms_enrollments WHERE course_id = ? AND student_id = ? LIMIT 1",
    [courseId, studentId],
  );
  return rows[0];
}

/**
 * The answer of the portal, with the rules of the browser added to it.
 *
 * The mobile app has its own origin, so the headers the browser needs are
 * put on the answer here rather than at every single place that answers.
 */
export async function GET(request: Request) {
  return corsResponse(request, await readPortal(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await actOnPortal(request));
}

async function readPortal(request: Request) {
  const params = new URL(request.url).searchParams;

  // The portal pass can also travel in a cookie, so a refresh keeps the
  // student signed in without a page full of long tokens.
  // The header wins: a pass in a query string ends up in every log between
  // the phone and the school. The query parameter stays for the web.
  const token = request.headers.get("x-portal-pass") || params.get("t") || "";
  const pass = verifyPortalPass(token);
  if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);

  try {
    const courseId = Number(params.get("course") || 0);
    const view = clean(params.get("view"));

    // The money, the attendance and the marks of this one student. The
    // phone asks for one view at a time so a slow answer never holds the
    // whole home screen hostage.
    if (view) {
      const student = await portalStudent(pass.studentId);
      if (!student) return json({ error: "Your student record could not be opened." }, 404);

      if (view === "fees") {
        return json({
          pass: createPortalPass(pass.studentId, student.name, student.admissionNo),
          student,
          fees: await portalFees(student),
        });
      }
      if (view === "attendance") {
        return json({
          pass: createPortalPass(pass.studentId, student.name, student.admissionNo),
          student,
          attendance: await portalAttendance(student),
        });
      }
      if (view === "exams") {
        return json({
          pass: createPortalPass(pass.studentId, student.name, student.admissionNo),
          student,
          exams: await portalExams(student),
        });
      }
      if (view === "diary") {
        const dayFmt = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
        const dayText = (value: unknown) => (value instanceof Date ? dayFmt.format(value) : String(value || "").slice(0, 10));
        const rows = await query<Row>(
          "SELECT diary_no, diary_date, subject_name, topic, classwork, homework, due_date, instructions, attachment_name, published_at" +
          " FROM homework_diaries WHERE status = 'Published' AND class_name = ? AND section_name = ?" +
          " ORDER BY diary_date DESC, id DESC LIMIT 60",
          [student.grade, student.section],
        );
        return json({
          pass: createPortalPass(pass.studentId, student.name, student.admissionNo),
          student,
          diary: rows.map((row) => ({
            diaryNo: String(row.diary_no || ""),
            diaryDate: dayText(row.diary_date),
            subjectName: String(row.subject_name || ""),
            topic: String(row.topic || ""),
            classwork: String(row.classwork || ""),
            homework: String(row.homework || ""),
            dueDate: dayText(row.due_date),
            instructions: String(row.instructions || ""),
            attachmentName: String(row.attachment_name || ""),
            publishedAt: row.published_at instanceof Date ? row.published_at.toISOString() : String(row.published_at || ""),
          })),
        });
      }
      return json({ error: "Choose a valid portal view." }, 400);
    }

    if (!Number.isInteger(courseId) || courseId <= 0) {
      const payload = await portalPayload(pass);
      if (!payload) return json({ error: "Your student record could not be opened." }, 404);
      return json(payload);
    }

    const enrollment = await enrollmentOf(courseId, pass.studentId);
    if (!enrollment) return json({ error: "You are not enrolled in this course." }, 403);
    if (String(enrollment.status) === "Withdrawn") {
      return json({ error: "Your place in this course was withdrawn. Ask your teacher to enrol you again." }, 403);
    }

    const student = await portalStudent(pass.studentId);
    if (!student) return json({ error: "Your student record could not be opened." }, 404);

    const [course] = await query<Row>(
      "SELECT id, course_code, title, summary, class_name, teacher_name FROM lms_courses WHERE id = ? LIMIT 1",
      [courseId],
    );
    if (!course) return json({ error: "This course is unavailable." }, 404);

    const lessons = await portalLessons(courseId, Number(enrollment.id));
    const courses = await portalCourses(pass.studentId);
    const live = await portalLive(student, courses.map((item) => item.id));

    return json({
      pass: createPortalPass(pass.studentId, student.name, student.admissionNo),
      student,
      course: {
        id: Number(course.id),
        courseCode: String(course.course_code || ""),
        title: String(course.title || ""),
        summary: String(course.summary || ""),
        className: String(course.class_name || ""),
        teacherName: String(course.teacher_name || ""),
      },
      enrollment: {
        id: Number(enrollment.id),
        status: String(enrollment.status || "Active"),
        progressPct: Number(enrollment.progress_pct || 0),
      },
      lessons,
      liveClasses: live,
    });
  } catch (error) {
    console.error("Student portal read failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The portal could not be opened." }, 500);
  }
}

async function actOnPortal(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }
  const action = clean(body.action) || "signin";

  try {
    if (action === "signin") {
      const result = await signInToPortal(
        String(body.admissionNo || ""),
        String(body.pin || ""),
        clientIp(request),
      );
      if (!result.ok) return json({ error: result.error }, result.status);
      return json(result.payload);
    }

    if (action === "set-own-pin") {
      // A student who has never used the portal sets their own PIN once,
      // with the admission number and the date of birth the register holds.
      const result = await setOwnPin(
        String(body.admissionNo || ""),
        String(body.dateOfBirth || ""),
        String(body.pin || ""),
        clientIp(request),
      );
      if (!result.ok) return json({ error: result.error }, result.status);
      return json(result.payload);
    }

    if (action === "progress") {
      const pass = verifyPortalPass(clean(body.pass));
      if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);
      const courseId = Number(body.courseId || 0);
      const lessonId = Number(body.lessonId || 0);
      const status = clean(body.status) as "Started" | "Completed";
      if (!Number.isInteger(courseId) || courseId <= 0) return json({ error: "Choose a course." }, 400);
      if (!Number.isInteger(lessonId) || lessonId <= 0) return json({ error: "Choose a lesson." }, 400);
      if (!["Started", "Completed"].includes(status)) return json({ error: "Choose a progress state." }, 400);

      const enrollment = await enrollmentOf(courseId, pass.studentId);
      if (!enrollment) return json({ error: "You are not enrolled in this course." }, 403);
      if (String(enrollment.status) === "Withdrawn") {
        return json({ error: "Your place in this course was withdrawn." }, 403);
      }

      const [lesson] = await query<Row>(
        "SELECT id, sequence_no, title, status FROM lms_lessons WHERE id = ? AND course_id = ? LIMIT 1",
        [lessonId, courseId],
      );
      if (!lesson) return json({ error: "The lesson is unavailable." }, 404);
      if (String(lesson.status) !== "Published") {
        return json({ error: "This lesson is not open yet." }, 409);
      }

      const connection = await db.getConnection();
      try {
        const result = await recordLessonProgress(connection, {
          enrollmentId: Number(enrollment.id),
          courseId,
          lessonId,
          status,
        });
        await connection.query(
          "INSERT INTO lms_course_events (course_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [courseId, `Lesson ${Number(lesson.sequence_no)} ${status.toLowerCase()}`, pass.name, "Student portal"],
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

    return json({ error: "Choose a valid portal action." }, 400);
  } catch (error) {
    console.error("Student portal action failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The portal action could not be completed." }, 500);
  }
}
