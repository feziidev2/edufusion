import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { changeExamState, examRows as selectExamRows, loadExamRoster, examScopeError } from "@/lib/exam-workflow";
import { recordedMark } from "@/lib/exam-grades";
import { specialMarkStatuses, validMark } from "@/lib/test-marks-entry";

/**
 * Exam Management > Marks Entry (PRD).
 *
 *   "Exam/class/subject/component choose > teacher entry/import > max/pass/
 *    special-status checks > draft > submit > coordinator approve > lock.
 *    An authorized recheck opens a revised marks version and records its changes."
 */

type Rows = Record<string, unknown>[];

const LOCKED = ["Approved", "Published", "Locked"];

function canEdit(exam: Record<string, unknown>, submission?: Record<string, unknown>) {
  return exam.status === "Marks Open" && submission?.status !== "Submitted" && submission?.status !== "Approved";
}

function markState(mark?: Record<string, unknown>) {
  const record = recordedMark(mark);
  return { obtained: record.marks, status: specialMarkStatuses.find((item) => item === record.status) ?? null };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });
  const campus = campusFromCookie(request);

  try {
    const url = new URL(request.url);
    const examId = Number(url.searchParams.get("examId"));
    if (url.searchParams.has("examId") && (!Number.isSafeInteger(examId) || examId < 1)) return bad("Choose a valid exam.");
    const isAdmin = user.role === "admin";
    const mineSql = (isAdmin ? "" : " AND created_by_id = ?") + (campus ? " AND campus = ?" : "");
    const mineParams = [...(isAdmin ? [] : [user.id]), ...(campus ? [campus] : [])];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    if (examId) {
      const [e] = await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId]);
      const scope = examScopeError(e, user, campus);
      if (scope) return scope;
      const [roster, marks, [sub]] = await Promise.all([
        loadExamRoster(q, e), q("SELECT * FROM exam_marks WHERE exam_id = ?", [examId]),
        q("SELECT * FROM exam_mark_submissions WHERE exam_id = ?", [examId]),
      ]);
      const marksById = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
      const mapped = roster.map((r) => {
        const entry = markState(marksById.get(Number(r.id)));
        return {
          studentId: Number(r.id),
          admissionNo: String(r.admission_no || ""),
          fullName: String(r.full_name || ""),
          rollNumber: String(r.roll_number || ""),
          section: String(r.section || ""),
          obtained: entry.obtained,
          entryStatus: entry.status || "",
        };
      });
      return NextResponse.json({
        exam: {
          id: Number(e.id),
          examNo: String(e.exam_no || ""),
          name: String(e.name || ""),
          className: String(e.class_name || ""),
          subjectName: String(e.subject_name || ""),
          maxMarks: Number(e.max_marks) || 0,
          passMarks: Number(e.pass_marks) || 0,
          status: String(e.status || ""),
          assessmentDate: fmtDate(e.assessment_date),
          campus: String(e.campus || ""),
          academicYearName: String(e.academic_year_name || ""),
          term: String(e.term || ""),
        },
        roster: mapped,
        submission: sub ? { status: String(sub.status), version: Number(sub.version), submittedBy: String(sub.submitted_by || ""), submittedAt: sub.submitted_at ? fmtDateTime(sub.submitted_at) : "", reviewNote: String(sub.review_note || "") } : null,
        editable: canEdit(e, sub),
        locked: LOCKED.includes(String(e.status)),
        userRole: user.role,
      });
    }

    const exams = (await q(
      `SELECT id, exam_no, name, class_name, subject_name, campus, max_marks, pass_marks, status, assessment_date FROM exams
        WHERE is_archived = 0${mineSql} ORDER BY assessment_date DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const subs = exams.length ? await q("SELECT exam_id, status FROM exam_mark_submissions WHERE exam_id IN (?)", [exams.map((exam) => exam.id)]) : [];
    const subMap = new Map<number, string>();
    for (const s of subs as Rows) subMap.set(Number(s.exam_id), String(s.status));
    const mapped = exams.map((e) => ({
      id: Number(e.id),
      examNo: String(e.exam_no || ""),
      name: String(e.name || ""),
      className: String(e.class_name || ""),
      subjectName: String(e.subject_name || ""),
      campus: String(e.campus || ""),
      maxMarks: Number(e.max_marks) || 0,
      passMarks: Number(e.pass_marks) || 0,
      status: String(e.status || ""),
      assessmentDate: fmtDate(e.assessment_date),
      submissionStatus: subMap.get(Number(e.id)) || "NotSubmitted",
    }));
    return NextResponse.json({
      exams: mapped,
      summary: {
        toEnter: mapped.filter((t) => t.status === "Marks Open" && t.submissionStatus !== "Submitted").length,
        pendingReview: mapped.filter((t) => t.submissionStatus === "Submitted").length,
        approved: mapped.filter((t) => t.submissionStatus === "Approved").length,
        locked: mapped.filter((t) => t.status === "Locked").length,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("exam-marks GET failed", err);
    return NextResponse.json({ error: "Marks could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });
  const campus = campusFromCookie(request);

  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Choose a valid marks action.");
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    if (kind === "save-marks") {
      const examId = Number(body.examId);
      const rows = body.rows as { studentId: number; obtained?: number | null; markStatus?: string | null;
        previous?: { obtained: number | null; status: string | null } }[];
      if (!Number.isSafeInteger(examId) || examId < 1) return bad("Choose an exam.");
      if (!Array.isArray(rows) || !rows.length || rows.some((row) => !row || !Number.isSafeInteger(row.studentId) || row.studentId < 1)) {
        return bad("Choose valid students before saving marks.");
      }
      const studentIds = [...new Set(rows.map((row) => row.studentId))];
      if (studentIds.length !== rows.length) return bad("Each student may appear only once per save.");
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const [e] = await selectExamRows(conn, "SELECT * FROM exams WHERE id = ? FOR UPDATE", [examId]);
        const scope = examScopeError(e, user, campus);
        if (scope) return scope;
        if (Number(e.is_archived) === 1) return bad("Restore the exam before saving marks.");
        const [sub] = await selectExamRows(conn, "SELECT * FROM exam_mark_submissions WHERE exam_id = ? FOR UPDATE", [examId]);
        if (!canEdit(e, sub)) return NextResponse.json({ error: "Marks entry must be open before marks can be changed." }, { status: 409 });
        const select = (sql: string, params?: unknown[]) => selectExamRows(conn, sql, params);
        const matching = await loadExamRoster(select, e, studentIds);
        if (matching.length !== studentIds.length) return bad("One or more students are outside this exam’s roster.");
        const existing = await select("SELECT student_id, obtained, entry_status FROM exam_marks WHERE exam_id = ? AND student_id IN (?)", [examId, studentIds]);
        const savedMarks = new Map(existing.map((mark) => [Number(mark.student_id), mark]));
        const names = new Map(matching.map((student) => [Number(student.id), String(student.full_name)]));
        const revision = Number(sub?.version || 1);
        const maxMarks = Number(e.max_marks) || 0;

        for (const r of rows) {
          const sid = Number(r.studentId);
          const status = r.markStatus ?? null;
          if (status !== null && !specialMarkStatuses.some((option) => option === status)) return bad("Choose a valid mark status.");
          const obtained = r.obtained ?? null;
          if (obtained !== null && (status || typeof obtained !== "number" || !validMark(String(obtained), maxMarks))) {
            return bad(`Enter either a status or a mark from 0 to ${maxMarks} with up to two decimal places for ${names.get(sid)}.`);
          }
          const old = markState(savedMarks.get(sid));
          if (old.obtained === obtained && old.status === status) continue;
          if (r.previous && (old.obtained !== r.previous.obtained || old.status !== r.previous.status)) {
            return NextResponse.json({ error: `Marks for ${names.get(sid)} changed elsewhere. Reload this exam before saving.` }, { status: 409 });
          }
          if (revision > 1) await conn.query(
            "INSERT INTO exam_mark_changes (exam_id, student_id, old_obtained, new_obtained, old_status, new_status, reason, actor, actor_id, version) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [examId, sid, old.obtained, obtained, old.status, status, String(sub.review_note || "Revised marks entry"), actor, user.id, revision],
          );
          await conn.query(
            `INSERT INTO exam_marks (exam_id, student_id, obtained, entry_status, entered_by, entered_by_id)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE obtained = VALUES(obtained), entry_status = VALUES(entry_status), entered_by = VALUES(entered_by), entered_by_id = VALUES(entered_by_id)`,
            [examId, sid, obtained, status, actor, user.id],
          );
        }
        if (!sub) {
          await conn.query("INSERT INTO exam_mark_submissions (exam_id, status, version) VALUES (?, 'Draft', 1)", [examId]);
        }
        await conn.commit();
        return NextResponse.json({ message: `Marks saved for ${rows.length} student(s).` });
      } finally {
        try {
          await conn.rollback();
          conn.release();
        } catch {
          conn.destroy();
        }
      }
    }

    if (["submit-for-review", "approve-marks", "return-marks", "recheck"].includes(kind)) {
      const examId = Number(body.examId);
      if (!Number.isSafeInteger(examId) || examId < 1) return bad("Choose an exam.");
      const action = kind === "submit-for-review" ? "send-review" : kind === "approve-marks" ? "approve" : kind === "return-marks" ? "return-marks" : "recheck";
      const note = text(action === "recheck" ? body.reason : body.note, action === "recheck" ? 230 : 255).trim();
      return await changeExamState(examId, action, user, campus, note);
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam-marks POST failed", err);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
