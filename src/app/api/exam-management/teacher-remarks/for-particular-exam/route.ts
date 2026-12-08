import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examError, examRows, examScopeError, loadExamRoster, type ExamRow } from "@/lib/exam-workflow";
import { text } from "@/lib/fee-rules";

const query = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const editActions = ["save-remark", "submit-remark"];
const reviewActions = ["approve-remarks", "return-remarks"];
const fields = ["classRemarks", "strengths", "improvements", "internalNotes"] as const;

function contents(row?: ExamRow) {
  return {
    classRemarks: String(row?.class_remarks || ""), strengths: String(row?.strengths || ""),
    improvements: String(row?.improvements || ""), internalNotes: String(row?.internal_notes || ""),
  };
}

function revision(row?: ExamRow) {
  return row ? createHash("sha256").update(JSON.stringify([row.id, row.status, row.updated_at, row.review_note, contents(row)])).digest("base64url") : "";
}

function examDetails(exam: ExamRow) {
  return {
    id: Number(exam.id), examNo: String(exam.exam_no || ""), name: String(exam.name || ""),
    className: String(exam.class_name || ""), subjectName: String(exam.subject_name || ""), campus: String(exam.campus || ""),
    status: String(exam.status || ""), assessmentDate: exam.assessment_date instanceof Date
      ? new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" }).format(exam.assessment_date)
      : String(exam.assessment_date || "").slice(0, 10),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const id = Number(searchParams.get("examId"));
  if (searchParams.has("examId") && !validId(id)) return examError("Choose a valid exam.");

  try {
    if (id) {
      const [exam] = await query("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [id]);
      const scopeError = examScopeError(exam, user, campus);
      if (scopeError) return scopeError;
      const [roster, remarks] = await Promise.all([
        loadExamRoster(query, exam), query("SELECT * FROM exam_remarks WHERE exam_id = ?", [id]),
      ]);
      const byStudent = new Map(remarks.map((row) => [Number(row.student_id), row]));
      return NextResponse.json({
        exam: examDetails(exam), userRole: user.role,
        roster: roster.map((student) => {
          const remark = byStudent.get(Number(student.id));
          return {
            studentId: Number(student.id), admissionNo: String(student.admission_no || ""), fullName: String(student.full_name || ""),
            rollNumber: String(student.roll_number || ""), section: String(student.section || ""),
            ...contents(remark), revision: revision(remark), status: String(remark?.status || "Not Entered"),
            remarkId: remark ? Number(remark.id) : null, reviewNote: String(remark?.review_note || ""),
          };
        }),
      });
    }

    const scope = (user.role === "admin" ? "" : " AND created_by_id = ?") + (campus ? " AND campus = ?" : "");
    const params = [...(user.role === "admin" ? [] : [user.id]), ...(campus ? [campus] : [])];
    const exams = await query("SELECT * FROM exams WHERE is_archived = 0" + scope + " ORDER BY assessment_date DESC, id DESC LIMIT 200", params);
    const counts = exams.length ? await query(`SELECT exam_id, COUNT(*) AS total, SUM(status = 'Draft') AS drafts,
      SUM(status = 'Submitted') AS pending, SUM(status = 'Approved') AS approved
      FROM exam_remarks WHERE exam_id IN (?) GROUP BY exam_id`, [exams.map((exam) => exam.id)]) : [];
    const byExam = new Map(counts.map((row) => [Number(row.exam_id), row]));
    const mapped = exams.map((exam) => {
      const count = byExam.get(Number(exam.id));
      return { ...examDetails(exam), remarkCount: Number(count?.total || 0), draftCount: Number(count?.drafts || 0),
        pendingCount: Number(count?.pending || 0), approvedCount: Number(count?.approved || 0) };
    });
    return NextResponse.json({
      exams: mapped, userRole: user.role,
      summary: {
        total: mapped.length,
        toWrite: mapped.filter((exam) => exam.remarkCount === 0).length,
        pendingReview: mapped.reduce((total, exam) => total + exam.pendingCount, 0),
        approved: mapped.reduce((total, exam) => total + exam.approvedCount, 0),
      },
    });
  } catch (error) {
    console.error("Exam remarks lookup failed", error);
    return examError("Remarks could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Enter a valid remarks action.");
  const kind = text(body.kind, 20);
  if (![...editActions, ...reviewActions].includes(kind)) return examError("Choose a supported remarks action.");
  if (reviewActions.includes(kind) && user.role !== "admin") return examError("Only an administrator can review remarks.", 403);
  const examId = Number(body.examId);
  if (!validId(examId)) return examError("Choose a valid exam.");

  try {
    const connection = await db.getConnection();
    const select = (sql: string, params?: unknown[]) => examRows(connection, sql, params);
    const actor = user.name || user.email || "office";

    try {
      await connection.beginTransaction();
      const [exam] = await select("SELECT * FROM exams WHERE id = ? AND is_archived = 0 FOR UPDATE", [examId]);
      const scopeError = examScopeError(exam, user, campusFromCookie(request));
      if (scopeError) return scopeError;

      if (editActions.includes(kind)) {
        const studentId = Number(body.studentId);
        if (!validId(studentId)) return examError("Choose a valid student.");
        const [student] = await loadExamRoster(select, exam, [studentId]);
        if (!student) return examError("This student is outside the selected exam roster.", 404);
        const [existing] = await select("SELECT * FROM exam_remarks WHERE exam_id = ? AND student_id = ?", [examId, studentId]);
        if (existing && existing.status !== "Draft") return examError("Submitted or approved remarks are read-only.", 409);
        if (body.revision !== undefined && body.revision !== revision(existing)) return examError("This remark changed elsewhere. Reload the exam before saving.", 409);
        const raw = fields.map((field) => body[field] ?? "");
        if (raw.some((value) => typeof value !== "string" || value.length > 1000)) return examError("Use up to 1,000 characters per field.");
        const [remark, strengths, improvements, internal] = (raw as string[]).map((value) => value.trim());
        if (kind === "submit-remark" && !remark && !strengths && !improvements) {
          return examError("Add a family-visible remark, strength, or improvement before submitting.");
        }
        if (!remark && !strengths && !improvements && !internal) return examError("Write at least one remark or note before saving.");
        const status = kind === "submit-remark" ? "Submitted" : "Draft";
        const values = [remark, strengths, improvements, internal, status, actor, user.id];
        if (existing) {
          await connection.query(`UPDATE exam_remarks SET class_remarks = ?, strengths = ?, improvements = ?, internal_notes = ?,
            status = ?, entered_by = ?, entered_by_id = ?, updated_at = NOW() WHERE id = ?`, [...values, existing.id]);
        } else {
          await connection.query(`INSERT INTO exam_remarks
            (class_remarks, strengths, improvements, internal_notes, status, entered_by, entered_by_id, exam_id, student_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...values, examId, studentId]);
        }
        await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [examId, status === "Draft" ? "Remark saved as draft" : "Remark submitted for review", actor, String(student.full_name)]);
        await connection.commit();
        return NextResponse.json({ message: `Remark ${status === "Draft" ? "saved as draft" : "submitted for review"} for ${student.full_name}.` });
      }

      const returning = kind === "return-remarks";
      const note = returning ? text(body.note, 255).trim() : "";
      if (returning && note.length < 5) return examError("Enter a review note with at least five characters.");
      const requested = body.remarkIds ?? [];
      if (!Array.isArray(requested) || requested.some((id) => typeof id !== "number" || !validId(id))) return examError("Choose valid remarks to review.");
      const pending = await select("SELECT id, student_id FROM exam_remarks WHERE exam_id = ? AND status = 'Submitted'", [examId]);
      const roster = pending.length ? await loadExamRoster(select, exam, pending.map((row) => Number(row.student_id))) : [];
      const eligibleStudents = new Set(roster.map((student) => Number(student.id)));
      const ids = pending.filter((row) => eligibleStudents.has(Number(row.student_id)) && (!requested.length || requested.includes(Number(row.id))))
        .map((row) => Number(row.id));
      if (!ids.length || (requested.length && ids.length !== new Set(requested).size)) return examError("No matching submitted remarks are available for review.", 409);
      await connection.query("UPDATE exam_remarks SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id IN (?)",
        [returning ? "Draft" : "Approved", actor, note, ids]);
      await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [examId, returning ? "Remarks returned" : "Remarks approved", actor, returning ? `${ids.length} returned · ${note}`.slice(0, 255) : `${ids.length} remark(s) approved`]);
      await connection.commit();
      return NextResponse.json({ message: `${ids.length} remark(s) ${returning ? "returned for corrections" : "approved"}.` });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Exam remarks action failed", error);
    return examError("The remarks action could not be completed.", 500);
  }
}
