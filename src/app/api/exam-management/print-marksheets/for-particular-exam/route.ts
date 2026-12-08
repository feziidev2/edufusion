import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { activeExamOverride, evaluateExamMark, recordedMark, type GradeBand } from "@/lib/exam-grades";
import { examError, examRows, examScopeError, loadExamRoster, type ExamRow } from "@/lib/exam-workflow";
import type { ExamPrintDetail, ExamPrintSource } from "@/lib/exam-print-marksheets";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const officialStatuses = ["Published", "Locked"];
const resultDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });

function source(exam: ExamRow): ExamPrintSource {
  return {
    id: Number(exam.id), examNo: String(exam.exam_no || ""), name: String(exam.name || ""),
    className: String(exam.class_name || ""), sectionNames: String(exam.section_names || ""),
    subjectName: String(exam.subject_name || ""), academicYear: String(exam.academic_year_name || ""),
    term: String(exam.term || ""), campus: String(exam.campus || ""), date: exam.assessment_date instanceof Date
      ? resultDate.format(exam.assessment_date) : String(exam.assessment_date || "").slice(0, 10),
    status: String(exam.status), official: officialStatuses.includes(String(exam.status)),
    maxMarks: Number(exam.max_marks), passMarks: Number(exam.pass_marks),
  };
}

async function grades(select: Query, examId: number) {
  const [assignment] = await select("SELECT scale_id, approved FROM exam_grade_scales WHERE exam_id = ? ORDER BY id DESC LIMIT 1", [examId]);
  if (Number(assignment?.approved) !== 1) return { bands: [], overrides: new Map<number, ExamRow>() };

  const [scale, saved] = await Promise.all([
    select("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [assignment.scale_id]),
    select("SELECT student_id, marks, max_marks, final_grade, override_reason FROM exam_student_grades WHERE exam_id = ? AND override_reason <> ''", [examId]),
  ]);
  const bands: GradeBand[] = scale.map((band) => ({
    grade: String(band.grade), minPct: Number(band.min_pct), maxPct: Number(band.max_pct), isPass: Number(band.is_pass) === 1, label: "",
  }));
  return { bands, overrides: new Map(saved.map((row) => [Number(row.student_id), row])) };
}

async function detail(select: Query, record: ExamRow): Promise<ExamPrintDetail> {
  const exam = source(record);
  const [roster, marks, gradeScale, [profile], [settings], [submission], remarks, positions] = await Promise.all([
    loadExamRoster(select, record),
    select("SELECT student_id, obtained, entry_status FROM exam_marks WHERE exam_id = ?", [exam.id]),
    grades(select, exam.id),
    select("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    select("SELECT marksheet_template FROM exam_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    select("SELECT version FROM exam_mark_submissions WHERE exam_id = ?", [exam.id]),
    exam.official ? select("SELECT student_id, class_remarks, strengths, improvements FROM exam_remarks WHERE exam_id = ? AND status = 'Approved'", [exam.id]) : [],
    exam.official ? select(`SELECT student_id, position_no, obtained FROM exam_position_holders
      WHERE exam_id = ? AND status = 'Published' AND version =
        (SELECT MAX(version) FROM exam_position_holders WHERE exam_id = ? AND status = 'Published')`, [exam.id, exam.id]) : [],
  ]);
  const byStudent = (rows: ExamRow[]) => new Map(rows.map((row) => [Number(row.student_id), row]));
  const markMap = byStudent(marks);
  const remarkMap = byStudent(remarks);
  const positionMap = byStudent(positions);
  const logo = String(profile?.logo || "");
  const template = settings?.marksheet_template;
  return {
    exam, version: Number(submission?.version) || 1,
    template: template === "detailed" || template === "compact" ? template : "standard",
    school: {
      name: String(profile?.school_name || "EduFusion School"),
      logo: /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/]+=*$/i.test(logo) ? logo : "",
    },
    students: roster.map((row) => {
      const id = Number(row.id);
      const { marks: obtained, status } = recordedMark(markMap.get(id));
      const evaluated = evaluateExamMark(obtained, exam.maxMarks, exam.passMarks, gradeScale.bands);
      const eligible = status !== "Withheld" && status !== "Not entered";
      const remark = eligible ? remarkMap.get(id) : undefined;
      const position = positionMap.get(id);
      return {
        id, name: String(row.full_name || ""), admissionNo: String(row.admission_no || ""),
        rollNumber: String(row.roll_number || ""), section: String(row.section || ""), eligible,
        obtained, percentage: evaluated.percentage,
        grade: activeExamOverride(gradeScale.overrides.get(id), obtained, exam.maxMarks, gradeScale.bands) || evaluated.grade,
        result: obtained === null ? status : evaluated.subjectPass ? "Pass" : "Fail",
        position: obtained !== null && position?.obtained != null && Number(position.obtained) === obtained ? Number(position.position_no) : null,
        remarks: [
          { label: "Teacher remarks", value: String(remark?.class_remarks || "") },
          { label: "Strengths", value: String(remark?.strengths || "") },
          { label: "Improvements", value: String(remark?.improvements || "") },
        ].filter((item) => item.value.trim()),
      };
    }),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const { searchParams } = new URL(request.url);
  const examId = Number(searchParams.get("examId"));
  if (searchParams.has("examId") && (!Number.isSafeInteger(examId) || examId < 1)) return examError("Choose a valid exam.");
  const campus = campusFromCookie(request);
  try {
    if (!examId) {
      const owner = user.role === "admin" ? "" : " AND created_by_id = ?";
      const exams = await query(
        "SELECT * FROM exams WHERE is_archived = 0" + (campus ? " AND campus = ?" : "") + owner +
          " ORDER BY assessment_date DESC, id DESC LIMIT 250",
        [...(campus ? [campus] : []), ...(owner ? [user.id] : [])],
      );
      return NextResponse.json({ exams: exams.map(source) });
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const select: Query = (sql, params) => examRows(connection, sql, params);
      const [exam] = await select("SELECT * FROM exams WHERE id = ? AND is_archived = 0 FOR UPDATE", [examId]);
      const scopeError = examScopeError(exam, user, campus);
      if (scopeError) return scopeError;
      return NextResponse.json(await detail(select, exam), { headers: { "Cache-Control": "private, no-store" } });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Exam marksheets lookup failed", error);
    return examError("Exam marksheets could not be loaded.", 500);
  }
}

