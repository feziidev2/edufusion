import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { changeExamState, examError, examRows, examScopeError, type ExamRow } from "@/lib/exam-workflow";
import { examSteps, examTypes, type ExamOptions, type ExamStep } from "@/lib/exam-list";

const query = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const schoolDate = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const examId = Number(searchParams.get("examId"));
  if (searchParams.has("examId") && (!Number.isSafeInteger(examId) || examId < 1)) return examError("Choose a valid exam.");

  try {
    if (examId) {
      const [exam] = await query("SELECT * FROM exams WHERE id = ?", [examId]);
      const scope = examScopeError(exam, user, campus);
      if (scope) return scope;
      const events = await query("SELECT event, actor, note, happened_at FROM exam_events WHERE exam_id = ? ORDER BY id DESC LIMIT 50", [examId]);
      return NextResponse.json({ exam: mapExam(exam), events: events.map((event) => ({
        event: String(event.event), actor: String(event.actor), note: String(event.note || ""), happenedAt: fmtDateTime(event.happened_at),
      })), userRole: user.role });
    }

    const scope = (campus ? " AND campus = ?" : "") + (user.role === "admin" ? "" : " AND created_by_id = ?");
    const params = [...(campus ? [campus] : []), ...(user.role === "admin" ? [] : [user.id])];
    const [exams, archived, counts, options] = await Promise.all([
      query("SELECT * FROM exams WHERE is_archived = 0" + scope + " ORDER BY assessment_date DESC, id DESC LIMIT 200", params),
      query("SELECT * FROM exams WHERE is_archived = 1" + scope + " ORDER BY assessment_date DESC, id DESC LIMIT 100", params),
      query("SELECT status, COUNT(*) AS total FROM exams WHERE is_archived = 0" + scope + " GROUP BY status", params),
      examOptions(),
    ]);
    const count = (status: string) => Number(counts.find((row) => row.status === status)?.total ?? 0);
    return NextResponse.json({
      exams: exams.map(mapExam), archived: archived.map(mapExam), options, userRole: user.role,
      summary: {
        total: counts.reduce((total, row) => total + Number(row.total), 0),
        draft: count("Draft"), scheduled: count("Scheduled"), published: count("Published"), locked: count("Locked"),
      },
    });
  } catch (error) {
    console.error("Exam list GET failed", error);
    return examError("Exams could not be loaded.", 500);
  }
}

async function examOptions(): Promise<ExamOptions> {
  const [years, campuses, classes, sections, subjects, staff, [general], [settings]] = await Promise.all([
    query("SELECT id, name, status FROM academic_years ORDER BY (status = 'Active') DESC, id DESC"),
    query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name"),
    query("SELECT id, name FROM classes WHERE status = 'Active' ORDER BY name"),
    query(`SELECT s.id, s.class_id, s.name, m.campus, m.session_name FROM sections s
      LEFT JOIN section_management m ON m.section_id = s.id WHERE s.status = 'Active' ORDER BY s.name`),
    query("SELECT id, name, total_marks, passing_marks FROM subjects WHERE status = 'Active' ORDER BY name"),
    query("SELECT CONCAT_WS(' ', first_name, last_name) AS name, campus FROM staff WHERE status IN ('Active','Probation','On Leave') ORDER BY name"),
    query("SELECT term_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    query("SELECT max_marks_default, pass_marks_default FROM exam_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
  ]);
  const max = Number(settings?.max_marks_default) || 100;
  const pass = settings ? Number(settings.pass_marks_default) : 40;
  return {
    years: years.map((row) => ({ id: Number(row.id), name: String(row.name), status: String(row.status) })),
    campuses: campuses.map((row) => String(row.name)),
    classes: classes.map((row) => ({ id: Number(row.id), name: String(row.name) })),
    sections: sections.map((row) => ({ id: Number(row.id), classId: Number(row.class_id), name: String(row.name),
      campus: String(row.campus || ""), session: String(row.session_name || "") })),
    subjects: subjects.map((row) => ({ id: Number(row.id), name: String(row.name), maxMarks: Number(row.total_marks), passMarks: Number(row.passing_marks) })),
    coordinators: staff.map((row) => ({ name: String(row.name), campus: String(row.campus || "") })),
    defaults: { term: String(general?.term_name || ""), maxMarks: max, passMarks: Math.min(pass, max), date: schoolDate() },
  };
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Enter valid exam details.");
  const action = text(body.kind, 25) || "save-draft";
  const campus = campusFromCookie(request);
  const examId = body.examId == null ? 0 : Number(body.examId);
  if (!Number.isSafeInteger(examId) || examId < 0) return examError("Choose a valid exam.");

  try {
    if (action === "save-draft") return await saveDraft(body, examId, user, campus);
    if (!examId) return examError("Choose an exam.");
    if (action === "archive" || action === "restore" || Object.hasOwn(examSteps, action)) {
      return await changeExamState(examId, action as ExamStep | "archive" | "restore", user, campus, text(body.note, 255).trim());
    }
    return examError("Unknown exam action.");
  } catch (error) {
    console.error("Exam list POST failed", error);
    return examError("The exam action could not be completed.", 500);
  }
}

function decimal(value: unknown) {
  return /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(value ?? "")) ? Number(value) : NaN;
}

async function saveDraft(
  body: Record<string, unknown>, id: number, user: NonNullable<Awaited<ReturnType<typeof getSessionUser>>>, scope: string,
) {
  const name = text(body.name, 150).trim();
  const examType = text(body.examType, 20).trim() || "Term";
  const term = text(body.term, 40).trim();
  const campus = text(body.campus, 100).trim();
  const yearId = Number(body.academicYearId);
  const classId = Number(body.classId);
  const subjectId = Number(body.subjectId);
  const sections = Array.isArray(body.sectionIds) ? body.sectionIds : text(body.sectionIds, 120).split(",");
  const sectionIds = [...new Set(sections.map(Number))];
  const max = decimal(body.maxMarks);
  const pass = decimal(body.passMarks);
  const weight = decimal(body.weight);
  const date = text(body.assessmentDate, 24).trim();
  const coordinator = text(body.coordinator, 120).trim();

  if (!name) return examError("Enter an exam name.");
  if (!examTypes.some((type) => type === examType)) return examError("Choose a valid exam type.");
  if (!term) return examError("Enter a term.");
  if (!campus || (scope && campus !== scope)) return examError("Choose a campus within the current campus selection.");
  if (![yearId, classId, subjectId, ...sectionIds].every((value) => Number.isSafeInteger(value) && value > 0) ||
      !sectionIds.length || sectionIds.join(",").length > 120) return examError("Choose a session, class, subject, and at least one valid section.");
  if (!(max > 0 && max <= 999999.99)) return examError("Maximum marks must be greater than zero and fit within six digits.");
  if (!(pass >= 0 && pass <= max)) return examError("Pass marks must be between zero and the maximum marks.");
  if (!(weight >= 0 && weight <= 100)) return examError("Weight must be between zero and 100.");
  const dateValue = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1000-01-01" || Number.isNaN(dateValue.getTime()) ||
      dateValue.toISOString().slice(0, 10) !== date) return examError("Enter a valid assessment date.");

  const actor = user.name || user.email || "office";
  const connection = await db.getConnection();
  const lockName = "exam-number:" + String(process.env.DB_NAME ?? "").slice(0, 50);
  let locked = false;
  try {
    if (!id) {
      const [lock] = await examRows(connection, "SELECT GET_LOCK(?, 5) AS acquired", [lockName]);
      locked = Number(lock.acquired) === 1;
      if (!locked) return examError("Another exam is being created. Try again.", 409);
    }
    await connection.beginTransaction();
    if (id) {
      const [exam] = await examRows(connection, "SELECT * FROM exams WHERE id = ? FOR UPDATE", [id]);
      const error = examScopeError(exam, user, scope);
      if (error) return error;
      if (exam.status !== "Draft" || Number(exam.is_archived) === 1) return examError("Only active draft exams can be edited.", 409);
    }

    const [year] = await examRows(connection, "SELECT name FROM academic_years WHERE id = ?", [yearId]);
    const [campusRecord] = await examRows(connection, "SELECT name FROM campuses WHERE name = ? AND status = 'Active'", [campus]);
    const [schoolClass] = await examRows(connection, "SELECT name FROM classes WHERE id = ? AND status = 'Active'", [classId]);
    const [subject] = await examRows(connection, "SELECT name FROM subjects WHERE id = ? AND status = 'Active'", [subjectId]);
    if (!year || !campusRecord || !schoolClass || !subject) return examError("One or more catalog choices are no longer available. Refresh and try again.", 409);

    const chosen = await examRows(connection,
      `SELECT s.id, s.name FROM sections s LEFT JOIN section_management m ON m.section_id = s.id
       WHERE s.status = 'Active' AND s.class_id = ? AND s.id IN (?)
         AND (COALESCE(m.campus, '') = '' OR m.campus = ?) AND (COALESCE(m.session_name, '') = '' OR m.session_name = ?)
       ORDER BY s.name, s.id`, [classId, sectionIds, campusRecord.name, year.name]);
    const sectionNames = chosen.map((row) => String(row.name)).join(", ");
    if (chosen.length !== sectionIds.length || sectionNames.length > 255) return examError("Choose sections for the selected class, campus, and session.");

    const fields = [name, examType, yearId, year.name, term, campusRecord.name, classId, schoolClass.name,
      chosen.map((row) => row.id).join(","), sectionNames, subjectId, subject.name, max, pass, date, weight, coordinator];
    if (id) {
      await connection.query(`UPDATE exams SET name = ?, exam_type = ?, academic_year_id = ?, academic_year_name = ?, term = ?, campus = ?,
        class_id = ?, class_name = ?, section_ids = ?, section_names = ?, subject_id = ?, subject_name = ?,
        max_marks = ?, pass_marks = ?, assessment_date = ?, weight = ?, coordinator = ?, updated_at = NOW() WHERE id = ?`, [...fields, id]);
      await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, 'Draft updated', ?, ?)", [id, actor, `Weight ${weight}% · maximum ${max}`]);
      await connection.commit();
      return NextResponse.json({ message: "Exam draft updated.", examId: id });
    }

    const prefix = "EXM-" + schoolDate().slice(0, 4) + "-";
    const [last] = await examRows(connection, "SELECT exam_no FROM exams WHERE exam_no LIKE ? ORDER BY exam_no DESC LIMIT 1", [prefix + "%"]);
    const sequence = Number(String(last?.exam_no || "").match(/(\d+)$/)?.[1] ?? 0) + 1;
    const examNo = prefix + String(sequence).padStart(6, "0");
    const [result] = await connection.query(`INSERT INTO exams
      (exam_no, name, exam_type, academic_year_id, academic_year_name, term, campus, class_id, class_name,
       section_ids, section_names, subject_id, subject_name, max_marks, pass_marks, assessment_date, weight, coordinator, status, created_by, created_by_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?)`, [examNo, ...fields, actor, user.id]);
    const examId = (result as { insertId: number }).insertId;
    await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, 'Draft created', ?, ?)", [examId, actor, term]);
    await connection.commit();
    return NextResponse.json({ message: examNo + " saved as Draft.", examId, examNo });
  } finally {
    try {
      await connection.rollback();
      if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

function mapExam(e: Record<string, unknown>) {
  return {
    id: Number(e.id),
    examNo: String(e.exam_no || ""),
    name: String(e.name || ""),
    examType: String(e.exam_type || ""),
    academicYearId: e.academic_year_id ? Number(e.academic_year_id) : null,
    academicYearName: String(e.academic_year_name || ""),
    term: String(e.term || ""),
    campus: String(e.campus || ""),
    classId: e.class_id ? Number(e.class_id) : null,
    className: String(e.class_name || ""),
    sectionIds: String(e.section_ids || ""),
    sectionNames: String(e.section_names || ""),
    subjectId: e.subject_id ? Number(e.subject_id) : null,
    subjectName: String(e.subject_name || ""),
    maxMarks: Number(e.max_marks) || 0,
    passMarks: Number(e.pass_marks) || 0,
    assessmentDate: fmtDate(e.assessment_date),
    weight: Number(e.weight) || 0,
    gradingScale: String(e.grading_scale || ""),
    status: String(e.status || ""),
    isArchived: Number(e.is_archived) === 1,
    createdBy: String(e.created_by || ""),
    coordinator: String(e.coordinator || ""),
    createdAt: fmtDateTime(e.created_at),
  };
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

