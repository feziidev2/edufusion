import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import type { ExamRow } from "@/lib/exam-workflow";
import {
  lmsLessonTypes, type LmsCourse, type LmsCourseDetail, type LmsDirectory,
  type LmsLearner, type LmsLesson,
} from "@/lib/lms";
import { sanitizeLessonHtml } from "@/lib/lms-content";
import { recomputeCourseProgress, recordLessonProgress } from "@/lib/lms-progress";
import type { SessionUser } from "@/lib/session";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, values = []) => db.query(sql, values).then(([rows]) => rows as ExamRow[]);

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const date = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));
const stamp = (value: unknown) => (value instanceof Date ? clock.format(value) : String(value || ""));
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

class LmsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof LmsError) return json({ error: error.message }, error.status);
  console.error("LMS operation failed", error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error");
  return json({ error: "The LMS operation could not be completed." }, 500);
}

const admin = (user: SessionUser) => user.role === "admin";

/** Course list with real lesson / enrolment / progress aggregates. */
async function courseRows(q: Query) {
  return q(`SELECT c.*,
      (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = c.id) AS lesson_count,
      (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = c.id AND l.status = 'Published') AS published_lessons,
      (SELECT COUNT(*) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status <> 'Withdrawn') AS enrolled_count,
      (SELECT COUNT(*) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status = 'Completed') AS completed_count,
      (SELECT ROUND(AVG(e.progress_pct)) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status <> 'Withdrawn') AS average_progress
    FROM lms_courses c ORDER BY c.id DESC`);
}

function course(row: ExamRow): LmsCourse {
  return {
    id: Number(row.id),
    courseCode: String(row.course_code),
    title: String(row.title),
    summary: String(row.summary || ""),
    className: String(row.class_name || ""),
    teacherName: String(row.teacher_name || ""),
    requireAllLessons: Number(row.require_all_lessons) === 1,
    status: row.status as LmsCourse["status"],
    version: Number(row.version),
    publishedAt: stamp(row.published_at),
    createdBy: String(row.created_by || ""),
    lessonCount: Number(row.lesson_count || 0),
    publishedLessons: Number(row.published_lessons || 0),
    enrolledCount: Number(row.enrolled_count || 0),
    completedCount: Number(row.completed_count || 0),
    averageProgress: Number(row.average_progress || 0),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  campusFromCookie(request);
  const params = new URL(request.url).searchParams;
  try {
    if (params.has("courseId")) {
      const id = Number(params.get("courseId"));
      if (!validId(id)) throw new LmsError("Choose a course.");
      const [row] = await query("SELECT * FROM lms_courses WHERE id = ?", [id]);
      if (!row) throw new LmsError("The course is unavailable.", 404);
      const [lessonRows, learnerRows, events] = await Promise.all([
        query(`SELECT l.*, (SELECT COUNT(*) FROM lms_lesson_progress p JOIN lms_enrollments e ON e.id = p.enrollment_id
            WHERE p.lesson_id = l.id AND p.status = 'Completed') AS completed_count
          FROM lms_lessons l WHERE l.course_id = ? ORDER BY l.sequence_no, l.id`, [id]),
        query(`SELECT e.id AS enrollment_id, e.student_id, e.admission_no, e.student_name, e.status, e.progress_pct,
            e.enrolled_at, e.completed_at, s.grade AS class_name, s.section AS section_name,
            (SELECT COUNT(*) FROM lms_lesson_progress p WHERE p.enrollment_id = e.id AND p.status = 'Completed') AS completed_lessons,
            (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = e.course_id AND l.status = 'Published') AS total_lessons
          FROM lms_enrollments e JOIN students s ON s.id = e.student_id WHERE e.course_id = ?
          ORDER BY e.student_name`, [id]),
        query("SELECT id, event, actor, note, occurred_at FROM lms_course_events WHERE course_id = ? ORDER BY id DESC LIMIT 40", [id]),
      ]);
      const detail: LmsCourseDetail = {
        course: { ...course(row), lessonCount: lessonRows.length },
        lessons: lessonRows.map((lesson): LmsLesson => ({
          id: Number(lesson.id),
          courseId: Number(lesson.course_id),
          sequenceNo: Number(lesson.sequence_no),
          title: String(lesson.title),
          lessonType: lesson.lesson_type as LmsLesson["lessonType"],
          content: String(lesson.content || ""),
          durationMinutes: Number(lesson.duration_minutes || 0),
          releaseDate: date(lesson.release_date),
          status: lesson.status as LmsLesson["status"],
          completedCount: Number(lesson.completed_count || 0),
        })),
        learners: learnerRows.map((learner): LmsLearner => ({
          enrollmentId: Number(learner.enrollment_id),
          studentId: Number(learner.student_id),
          admissionNo: String(learner.admission_no || ""),
          fullName: String(learner.student_name || ""),
          className: String(learner.class_name || ""),
          sectionName: String(learner.section_name || ""),
          status: learner.status as LmsLearner["status"],
          progressPct: Number(learner.progress_pct || 0),
          completedLessons: Number(learner.completed_lessons || 0),
          totalLessons: Number(learner.total_lessons || 0),
          enrolledAt: stamp(learner.enrolled_at),
          completedAt: stamp(learner.completed_at),
        })),
        history: events.map((event) => ({
          id: Number(event.id), event: String(event.event), actor: String(event.actor),
          note: String(event.note || ""), occurred: stamp(event.occurred_at),
        })),
      };
      return json(detail);
    }

    if (params.has("search")) {
      const needle = clean(params.get("search")).slice(0, 160);
      const rows = await query("SELECT id, full_name, admission_no, grade, section, status, campus FROM students" +
        " WHERE status = 'Active' AND LOCATE(?, CONCAT_WS(' ', full_name, admission_no)) > 0 ORDER BY full_name, id LIMIT 50", [needle]);
      return json({
        students: rows.map((row) => ({
          id: Number(row.id), fullName: String(row.full_name || ""), admissionNo: String(row.admission_no || ""),
          className: String(row.grade || ""), sectionName: String(row.section || ""), campus: String(row.campus || ""),
        })),
      });
    }

    const rows = await courseRows(query);
    const [summaryRow, classes, teachers] = await Promise.all([
      query(`SELECT COUNT(*) AS courses,
          COALESCE(SUM(c.status = 'Published'), 0) AS published,
          COALESCE(SUM((SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = c.id)), 0) AS lessons,
          COALESCE(SUM((SELECT COUNT(*) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status <> 'Withdrawn')), 0) AS learners,
          COALESCE(ROUND(AVG((SELECT AVG(e.progress_pct) FROM lms_enrollments e WHERE e.course_id = c.id AND e.status <> 'Withdrawn'))), 0) AS average_progress
        FROM lms_courses c`),
      query("SELECT name FROM classes WHERE status = 'Active' ORDER BY id"),
      query("SELECT DISTINCT teacher_name FROM lms_courses WHERE teacher_name <> '' ORDER BY teacher_name"),
    ]);
    const [summary] = summaryRow;
    const directory: LmsDirectory = {
      courses: rows.map(course),
      summary: {
        courses: Number(summary?.courses || 0),
        published: Number(summary?.published || 0),
        lessons: Number(summary?.lessons || 0),
        learners: Number(summary?.learners || 0),
        averageProgress: Number(summary?.average_progress || 0),
      },
      classes: classes.map((row) => String(row.name)),
      teacherNames: teachers.map((row) => String(row.teacher_name)),
      userRole: user.role,
      today: day.format(new Date()),
    };
    return json(directory);
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!admin(user)) return json({ error: "This action requires an administrator." }, 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Enter a valid LMS action." }, 400);
  const action = clean(body.action);
  if (!["create-course", "publish-course", "add-lesson", "publish-lesson", "unpublish-lesson", "enroll", "enroll-class", "unenroll", "progress"].includes(action)) {
    return json({ error: "Choose a valid LMS action." }, 400);
  }
  const actor = user.name || user.email;

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q: Query = (sql, values) => connection.query(sql, values).then(([rows]) => rows as ExamRow[]);
      const log = (courseId: number, event: string, note = "") =>
        q("INSERT INTO lms_course_events (course_id, event, actor, note) VALUES (?, ?, ?, ?)", [courseId, event, actor, note]);
      const [courseRow] = await q("SELECT * FROM lms_courses WHERE id = ?", [Number(body.courseId || 0)]);

      if (action === "create-course") {
        const title = clean(body.title);
        const summary = clean(body.summary);
        const className = clean(body.className);
        const teacherName = clean(body.teacherName);
        if (!title || title.length > 180) throw new LmsError("Enter a course title (up to 180 characters).");
        if (!className) throw new LmsError("Choose the class this course is for.");
        if (!teacherName || teacherName.length > 120) throw new LmsError("Enter the teacher who runs this course.");
        if (summary.length > 400) throw new LmsError("Summary is limited to 400 characters.");
        const code = `LMS-${new Date().getFullYear()}-${String(Date.now()).slice(-5)}`;
        const [result] = await connection.query(
          "INSERT INTO lms_courses SET course_code=?, title=?, summary=?, class_name=?, teacher_name=?, require_all_lessons=?, status='Draft', created_by=?, created_by_id=?",
          [code, title, summary, className, teacherName, body.requireAllLessons === false ? 0 : 1, actor, user.id]);
        const id = (result as { insertId: number }).insertId;
        await log(id, "Course drafted", title);
        await connection.commit();
        return json({ courseId: id, courseCode: code });
      }

      if (!courseRow) throw new LmsError("The course is unavailable.", 404);
      const courseId = Number(courseRow.id);

      if (action === "publish-course") {
        if (String(courseRow.status) !== "Draft") throw new LmsError("Only a draft course can be published.", 409);
        const [lessons] = await q("SELECT COUNT(*) AS n FROM lms_lessons WHERE course_id = ? AND status = 'Published'", [courseId]);
        if (!Number(lessons?.n || 0)) throw new LmsError("Publish at least one lesson before publishing the course.", 409);
        await q("UPDATE lms_courses SET status='Published', published_at=NOW(), version=version+1 WHERE id=?", [courseId]);
        await log(courseId, "Course published", `Version ${Number(courseRow.version) + 1}`);
      }

      if (action === "add-lesson") {
        if (String(courseRow.status) === "Archived") throw new LmsError("An archived course cannot take new lessons.", 409);
        const title = clean(body.title);
        const lessonType = clean(body.lessonType) as LmsLesson["lessonType"];
        // A document lesson holds markup, so it is reduced to a safe set of
        // tags before it is stored — the same set the surfaces render.
        const content = lessonType === "Text" ? sanitizeLessonHtml(String(body.content || "")) : clean(body.content);
        const duration = Math.max(0, Math.min(600, Number(body.durationMinutes) || 0));
        const releaseDate = clean(body.releaseDate);
        if (!title || title.length > 180) throw new LmsError("Enter a lesson title (up to 180 characters).");
        if (!lmsLessonTypes.includes(lessonType)) throw new LmsError("Choose a lesson type.");
        // Each lesson type carries its own kind of content: a rich text document,
        // a web link, an uploaded file, an uploaded video (or a video link) and
        // plain notes for a quiz.
        const httpLink = /^https?:\/\//i.test(content);
        const assetPath = /^\/api\/lms\/assets\/[a-f0-9-]{36}\.[a-z0-9]{2,5}$/i.test(content);
        if (lessonType === "Link" && !httpLink) {
          throw new LmsError("A link lesson needs a full http(s) link.");
        }
        if (lessonType === "Video" && !httpLink && !assetPath) {
          throw new LmsError("A video lesson needs an uploaded video or a http(s) video link.");
        }
        if (lessonType === "File" && !assetPath) {
          throw new LmsError("Upload the file for this lesson before saving it.");
        }
        if (lessonType === "Text") {
          const plain = content.replace(/<[^>]*>/g, "").trim();
          if (!plain) throw new LmsError("Write the lesson content before saving it.");
          if (plain.length > 8000) throw new LmsError("Lesson content is limited to 8000 characters.");
          if (content.length > 40000) throw new LmsError("Lesson content is too large to save.");
        }
        if (lessonType === "Quiz") {
          if (!content) throw new LmsError("Add the quiz notes or questions.");
          if (content.length > 2000) throw new LmsError("Lesson content is limited to 2000 characters.");
        }
        if (lessonType !== "Text" && lessonType !== "Quiz" && content.length > 2000) {
          throw new LmsError("Lesson content is limited to 2000 characters.");
        }
        if (releaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) throw new LmsError("Enter a valid release date.");
        const [maxRow] = await q("SELECT COALESCE(MAX(sequence_no), 0) AS maxno FROM lms_lessons WHERE course_id = ?", [courseId]);
        const sequenceNo = Number(maxRow?.maxno || 0) + 1;
        await q("INSERT INTO lms_lessons SET course_id=?, sequence_no=?, title=?, lesson_type=?, content=?, duration_minutes=?, release_date=?, status='Draft'",
          [courseId, sequenceNo, title, lessonType, content, duration, releaseDate || null]);
        await log(courseId, `Lesson ${sequenceNo} drafted`, title);
      }

      if (action === "publish-lesson") {
        const lessonId = Number(body.lessonId || 0);
        if (!validId(lessonId)) throw new LmsError("Choose a lesson.");
        const [lesson] = await q("SELECT * FROM lms_lessons WHERE id = ? AND course_id = ?", [lessonId, courseId]);
        if (!lesson) throw new LmsError("The lesson is unavailable.", 404);
        if (String(lesson.status) === "Published") throw new LmsError("This lesson is already published.", 409);
        if (String(courseRow.status) === "Archived") throw new LmsError("An archived course cannot publish lessons.", 409);
        await q("UPDATE lms_lessons SET status='Published' WHERE id=?", [lessonId]);
        // A new published lesson changes the denominator of every learner in
        // the course, so their percentages are recalculated here.
        await recomputeCourseProgress(connection, courseId);
        await log(courseId, `Lesson ${Number(lesson.sequence_no)} published`, String(lesson.title));
      }

      if (action === "unpublish-lesson") {
        const lessonId = Number(body.lessonId || 0);
        if (!validId(lessonId)) throw new LmsError("Choose a lesson.");
        const [lesson] = await q("SELECT * FROM lms_lessons WHERE id = ? AND course_id = ?", [lessonId, courseId]);
        if (!lesson) throw new LmsError("The lesson is unavailable.", 404);
        if (String(lesson.status) !== "Published") throw new LmsError("This lesson is not published.", 409);
        // Pulling a lesson back hides it from the learners again, so their
        // progress is recalculated against the lessons that remain open.
        await q("UPDATE lms_lessons SET status='Draft' WHERE id=?", [lessonId]);
        await recomputeCourseProgress(connection, courseId);
        await log(courseId, `Lesson ${Number(lesson.sequence_no)} unpublished`, String(lesson.title));
      }

      if (action === "enroll") {
        const studentId = Number(body.studentId || 0);
        if (!validId(studentId)) throw new LmsError("Choose a student.");
        const [student] = await q("SELECT id, full_name, admission_no, grade, section, status FROM students WHERE id = ?", [studentId]);
        if (!student) throw new LmsError("The student is unavailable.", 404);
        if (String(student.status) !== "Active") throw new LmsError("Only active students can be enrolled.");
        if (String(courseRow.status) !== "Published") throw new LmsError("Publish the course before enrolling learners.", 409);
        const [existing] = await q("SELECT id, status FROM lms_enrollments WHERE course_id = ? AND student_id = ?", [courseId, studentId]);
        if (existing && String(existing.status) !== "Withdrawn") {
          throw new LmsError("This student is already enrolled.", 409);
        }
        if (existing) {
          // A withdrawn learner comes back with a clean slate: the old lesson
          // states are cleared so the progress of the new enrolment is honest.
          await q("DELETE FROM lms_lesson_progress WHERE enrollment_id = ?", [existing.id]);
          await q("UPDATE lms_enrollments SET status='Active', progress_pct=0, completed_at=NULL, student_name=?, admission_no=? WHERE id=?",
            [String(student.full_name || ""), String(student.admission_no || ""), existing.id]);
          await log(courseId, "Learner re-enrolled", String(student.full_name || ""));
        } else {
          await q("INSERT INTO lms_enrollments SET course_id=?, student_id=?, admission_no=?, student_name=?, status='Active', progress_pct=0",
            [courseId, studentId, String(student.admission_no || ""), String(student.full_name || "")]);
          await log(courseId, "Learner enrolled", String(student.full_name || ""));
        }
      }

      if (action === "enroll-class") {
        // Every active student of the course's class joins at once. Learners
        // already enrolled are left alone; withdrawn ones come back fresh.
        if (!courseRow) throw new LmsError("The course is unavailable.", 404);
        if (String(courseRow.status) !== "Published") throw new LmsError("Publish the course before enrolling learners.", 409);
        const className = String(courseRow.class_name || "");
        if (!className) throw new LmsError("This course has no class. Edit the course and choose its class first.", 409);
        const classStudents = await q("SELECT id, full_name, admission_no FROM students WHERE status = 'Active' AND grade = ? ORDER BY full_name, id", [className]);
        if (!classStudents.length) throw new LmsError(`No active students found in ${className}.`, 404);
        const existingRows = await q("SELECT id, student_id, status FROM lms_enrollments WHERE course_id = ?", [courseId]);
        const byStudent = new Map(existingRows.map((row) => [Number(row.student_id), row]));
        let added = 0;
        for (const student of classStudents) {
          const existing = byStudent.get(Number(student.id));
          if (existing && String(existing.status) !== "Withdrawn") continue;
          if (existing) {
            await q("DELETE FROM lms_lesson_progress WHERE enrollment_id = ?", [existing.id]);
            await q("UPDATE lms_enrollments SET status='Active', progress_pct=0, completed_at=NULL, student_name=?, admission_no=? WHERE id=?",
              [String(student.full_name || ""), String(student.admission_no || ""), existing.id]);
          } else {
            await q("INSERT INTO lms_enrollments SET course_id=?, student_id=?, admission_no=?, student_name=?, status='Active', progress_pct=0",
              [courseId, Number(student.id), String(student.admission_no || ""), String(student.full_name || "")]);
          }
          added += 1;
        }
        await log(courseId, "Class enrolled", `${className} · ${added} added · ${classStudents.length - added} already enrolled`);
      }

      if (action === "unenroll") {
        const enrollmentId = Number(body.enrollmentId || 0);
        if (!validId(enrollmentId)) throw new LmsError("Choose an enrolment.");
        const [enrollment] = await q("SELECT * FROM lms_enrollments WHERE id = ? AND course_id = ?", [enrollmentId, courseId]);
        if (!enrollment) throw new LmsError("The enrolment is unavailable.", 404);
        if (String(enrollment.status) === "Withdrawn") throw new LmsError("This learner is already withdrawn.", 409);
        await q("UPDATE lms_enrollments SET status='Withdrawn' WHERE id=?", [enrollmentId]);
        await log(courseId, "Learner withdrawn", String(enrollment.student_name || ""));
      }

      if (action === "progress") {
        const enrollmentId = Number(body.enrollmentId || 0);
        const lessonId = Number(body.lessonId || 0);
        const status = clean(body.status) as "Started" | "Completed";
        if (!validId(enrollmentId) || !validId(lessonId)) throw new LmsError("Choose a learner and a lesson.");
        if (!["Started", "Completed"].includes(status)) throw new LmsError("Choose a progress state.");
        const [enrollment] = await q("SELECT * FROM lms_enrollments WHERE id = ? AND course_id = ?", [enrollmentId, courseId]);
        if (!enrollment) throw new LmsError("The enrolment is unavailable.", 404);
        if (String(enrollment.status) === "Withdrawn") throw new LmsError("A withdrawn learner has no progress.", 409);
        const [lesson] = await q("SELECT * FROM lms_lessons WHERE id = ? AND course_id = ?", [lessonId, courseId]);
        if (!lesson) throw new LmsError("The lesson is unavailable.", 404);
        if (String(lesson.status) !== "Published") throw new LmsError("Only published lessons count towards progress.", 409);
        const result = await recordLessonProgress(connection, { enrollmentId, courseId, lessonId, status });
        await log(courseId, `Lesson ${Number(lesson.sequence_no)} ${status.toLowerCase()}`,
          `${String(enrollment.student_name || "")} · ${result.done}/${result.total} lessons`);
      }

      await connection.commit();
      const [saved] = await q("SELECT * FROM lms_courses WHERE id = ?", [courseId]);
      return json({ course: course(saved), ok: true });
    } finally {
      try { await connection.rollback(); connection.release(); } catch { connection.destroy(); }
    }
  } catch (error) { return failure(error); }
}
