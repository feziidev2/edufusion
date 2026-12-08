import "server-only";

import type { PoolConnection } from "mysql2/promise";
import { NextResponse } from "next/server";
import type { SessionUser } from "@/lib/session";
import { db } from "@/lib/db";
import { adminExamSteps, examSteps, type ExamStep } from "@/lib/exam-list";

export type ExamRow = Record<string, unknown>;
export const examError = (error: string, status = 400) => NextResponse.json({ error }, { status });
export const examTimetableLockName = () => "exam-timetable:" + (process.env.DB_NAME || "").slice(0, 40);

export function examScopeError(exam: ExamRow | undefined, user: SessionUser, campus: string) {
  if (!exam || (campus && exam.campus !== campus)) return examError("This exam is unavailable in the selected campus.", 404);
  if (user.role !== "admin" && Number(exam.created_by_id) !== user.id) return examError("This exam belongs to another teacher.", 403);
  return null;
}

export async function examRows(connection: PoolConnection, sql: string, params: unknown[] = []) {
  const [rows] = await connection.query(sql, params);
  return rows as ExamRow[];
}

export function loadExamRoster(select: (sql: string, params?: unknown[]) => Promise<unknown[]>, exam: ExamRow, studentIds?: number[]): Promise<ExamRow[]> {
  const sections = String(exam.section_names || "").split(",").map((section) => section.trim()).filter(Boolean);
  if (!sections.length || studentIds?.length === 0) return Promise.resolve([]);
  const session = String(exam.academic_year_name || "");
  return select(`SELECT s.id, s.admission_no, s.full_name, s.guardian_name, s.guardian_mobile,
      COALESCE(e.roll_number, s.roll_number) AS roll_number, COALESCE(e.section_name, s.section) AS section
    FROM students s LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.session_name = ?
    WHERE ((e.id IS NOT NULL AND e.class_name = ?)
      OR (e.id IS NULL AND s.status = 'Active' AND s.grade = ? AND (? = '' OR EXISTS (
        SELECT 1 FROM academic_years a WHERE a.name = ? AND a.status = 'Active'))))
    AND COALESCE(e.section_name, s.section) IN (?)
    ${exam.campus ? "AND COALESCE(NULLIF(e.campus, ''), s.campus) = ?" : ""}
    ${studentIds ? "AND s.id IN (?)" : ""}
    ORDER BY COALESCE(NULLIF(COALESCE(e.roll_number, s.roll_number), ''), 'zz'), s.full_name, s.id`,
    [session, exam.class_name, exam.class_name, session, session, sections,
      ...(exam.campus ? [exam.campus] : []), ...(studentIds ? [studentIds] : [])]) as Promise<ExamRow[]>;
}

export async function changeExamState(
  id: number, action: ExamStep | "archive" | "restore" | "return-marks" | "recheck", user: SessionUser, campus: string, note: string,
) {
  if ((adminExamSteps.has(action) || action === "recheck") && user.role !== "admin") return examError("This action requires an administrator.", 403);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [exam] = await examRows(connection, "SELECT * FROM exams WHERE id = ? FOR UPDATE", [id]);
    const scope = examScopeError(exam, user, campus);
    if (scope) return scope;
    const actor = user.name || user.email || "office";
    const archived = Number(exam.is_archived) === 1;

    if (action === "archive" || action === "restore") {
      if (archived === (action === "archive")) return examError("The exam is already in that archive state.", 409);
      const event = action === "archive" ? "Archived" : "Restored";
      await connection.query("UPDATE exams SET is_archived = ?, updated_at = NOW() WHERE id = ?", [Number(!archived), id]);
      await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [id, event, actor, note]);
      await connection.commit();
      return NextResponse.json({ message: "Exam " + event.toLowerCase() + "." });
    }
    if (archived) return examError("Restore the exam before changing its status.", 409);

    const step = action === "return-marks" ? { from: "Under Review", to: "Marks Open", event: "Marks returned for corrections" }
      : action === "recheck" ? { from: String(exam.status), to: "Marks Open", event: "Recheck requested (revised version)" }
      : examSteps[action];
    if (exam.status !== step.from) return examError(`This action requires the exam to be ${step.from}. Refresh to see its current status.`, 409);

    let version: number | undefined;
    if (action === "send-review") {
      const roster = await loadExamRoster((sql, params) => examRows(connection, sql, params), exam);
      const [mark] = roster.length ? await examRows(connection,
        `SELECT student_id FROM exam_marks WHERE exam_id = ? AND student_id IN (?)
          AND (obtained IS NOT NULL OR entry_status IN ('Absent','Exempt','Withheld')) LIMIT 1`,
        [id, roster.map((student) => student.id)],
      ) : [];
      if (!mark) return examError("Save at least one mark or attendance status in Marks Entry before submitting.");
      await connection.query(
        `INSERT INTO exam_mark_submissions (exam_id, status, version, submitted_by, submitted_by_id, submitted_at)
          VALUES (?, 'Submitted', 1, ?, ?, NOW())
          ON DUPLICATE KEY UPDATE status = 'Submitted', submitted_by = VALUES(submitted_by),
            submitted_by_id = VALUES(submitted_by_id), submitted_at = NOW(),
            reviewed_by = '', reviewed_by_id = NULL, reviewed_at = NULL, review_note = ''`,
        [id, actor, user.id],
      );
    }

    if (action === "approve" || action === "return-marks" || action === "publish" || action === "recheck") {
      const [submission] = await examRows(connection, "SELECT status, version FROM exam_mark_submissions WHERE exam_id = ? FOR UPDATE", [id]);
      if (action === "approve" || action === "return-marks") {
        if (submission?.status !== "Submitted") return examError("This exam has no submitted marks to review.", 409);
        if (action === "return-marks" && note.length < 5) return examError("Enter a review note with at least 5 characters.");
        await connection.query(
          "UPDATE exam_mark_submissions SET status = ?, reviewed_by = ?, reviewed_by_id = ?, reviewed_at = NOW(), review_note = ? WHERE exam_id = ?",
          [action === "approve" ? "Approved" : "Returned", actor, user.id, note, id],
        );
      }
      if (action === "publish") {
        if (submission && submission.status !== "Approved") return examError("Approve the exam’s marks before publishing.", 409);
        const [scale] = await examRows(connection, "SELECT approved FROM exam_grade_scales WHERE exam_id = ? FOR UPDATE", [id]);
        if (scale && Number(scale.approved) !== 1) return examError("Approve the assigned scale in Exam Grades before publishing.", 409);
      }
      if (action === "recheck") {
        if (!["Approved", "Published", "Locked"].includes(String(exam.status))) return examError("Only approved or released marks can be reopened.", 409);
        if (note.length < 10) return examError("Enter a recheck reason with at least 10 characters.");
        if (submission?.status !== "Approved") return examError("Recheck requires approved marks.");
        version = Number(submission.version) + 1;
        await connection.query("UPDATE exam_mark_submissions SET version = ?, status = 'Returned', review_note = ? WHERE exam_id = ?", [version, "Recheck requested: " + note, id]);
      }
    }

    await connection.query("UPDATE exams SET status = ?, updated_at = NOW() WHERE id = ?", [step.to, id]);
    await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [id, step.event, actor, note]);
    await connection.commit();
    return NextResponse.json({ message: step.event + ".", version });
  } finally {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}
