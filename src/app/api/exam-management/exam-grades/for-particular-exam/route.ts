import type { PoolConnection } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { activeExamOverride, evaluateExamMark, examGradesReadOnly, recordedMark, type ExamScale, type GradeBand, type GradeExam, type GradeStudent } from "@/lib/exam-grades";
import { examError, loadExamRoster, examRows, examScopeError, type ExamRow } from "@/lib/exam-workflow";
import { text } from "@/lib/fee-rules";
import type { SessionUser } from "@/lib/session";
import { bandCoverage } from "@/lib/test-grading";
import { validMark } from "@/lib/test-marks-entry";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const numericId = (value: unknown) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
};
const scaleActions = ["assign-scale", "approve-scale", "save-student-grades", "override-grade"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const { searchParams } = new URL(request.url);
  const examId = numericId(searchParams.get("examId"));
  const scaleId = numericId(searchParams.get("scaleId"));
  const campus = campusFromCookie(request);
  const archived = searchParams.get("archived") === "1";
  if ((searchParams.has("examId") && !examId) || (searchParams.has("scaleId") && !scaleId)) return examError("Choose a valid exam or scale.");

  try {
    if (examId) {
      const [row] = await query("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId]);
      const error = examScopeError(row, user, campus);
      if (error) return error;
      const exam = mapExam(row);
      const [assignment] = await query("SELECT * FROM exam_grade_scales WHERE exam_id = ?", [examId]);
      const approved = Number(assignment?.approved) === 1;
      const [scales, records] = await Promise.all([
        loadScales(query, archived, Number(assignment?.scale_id) || 0),
        loadGradeRecords(query, row),
      ]);
      const assignedScale = scales.find((scale) => scale.id === Number(assignment?.scale_id)) ?? null;
      const students = records.map((record) => mapStudent(record, exam, approved ? assignedScale?.bands ?? [] : []));
      return NextResponse.json({
        exam, assignedScale, scales, scaleApproved: approved, approvedBy: String(assignment?.approved_by || ""),
        approvedAt: fmtDateTime(assignment?.approved_at), students,
        savedGrades: students.filter((student) => student.saved).map((student) => ({ ...student, maxMarks: exam.maxMarks })),
        userRole: user.role,
      });
    }

    const scales = await loadScales(query, archived);
    if (scaleId) {
      const scale = scales.find((item) => item.id === scaleId);
      return scale ? NextResponse.json({ scale, scales, userRole: user.role }) : examError("That scale is unavailable.", 404);
    }
    const scope = (campus ? " AND campus = ?" : "") + (user.role === "admin" ? "" : " AND created_by_id = ?");
    const exams = await query("SELECT * FROM exams WHERE is_archived = 0" + scope + " ORDER BY assessment_date DESC, id DESC",
      [...(campus ? [campus] : []), ...(user.role === "admin" ? [] : [user.id])]);
    return NextResponse.json({ exams: exams.map(mapExam), scales, userRole: user.role });
  } catch (error) {
    console.error("Exam grades GET failed", error);
    return examError("Grades could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Enter valid grading details.");
  const kind = text(body.kind, 25);
  const campus = campusFromCookie(request);

  try {
    if (kind === "save-scale") return await saveScale(body, user);
    if (kind === "preview") return await preview(body, user, campus);
    if (scaleActions.includes(kind)) return await changeGrades(kind, body, user, campus);
    return examError("Unknown grading action.");
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") return examError("That scale name and version already exist.", 409);
    console.error("Exam grades POST failed", error);
    return examError("The grading action could not be completed.", 500);
  }
}

async function transaction(run: (connection: PoolConnection, select: Query) => Promise<NextResponse>) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const response = await run(connection, (sql, params) => examRows(connection, sql, params));
    if (response.ok) await connection.commit();
    return response;
  } finally {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

async function saveScale(body: Record<string, unknown>, user: SessionUser) {
  const name = text(body.name, 120).trim();
  const version = text(body.version, 40).trim();
  const description = text(body.description, 255).trim();
  const id = numericId(body.scaleId);
  if (!name || !version) return examError("Enter a grading scale name and version.");
  if (body.scaleId != null && body.scaleId !== "" && body.scaleId !== 0 && !id) return examError("Choose a valid scale.");
  if (!Array.isArray(body.bands) || !body.bands.length || body.bands.length > 30) return examError("Enter between 1 and 30 grade bands.");

  const normalized: GradeBand[] = [];
  const seen = new Set<string>();
  for (const item of body.bands) {
    if (!item || typeof item !== "object") return examError("Enter valid grade bands.");
    const grade = text(item.grade, 12).trim();
    const min = String(item.minPct ?? "").trim();
    const max = String(item.maxPct ?? "").trim();
    if (!grade || seen.has(grade.toLowerCase())) return examError("Each band needs a unique grade.");
    if (!validMark(min, 100) || !validMark(max, 100) || Number(min) > Number(max)) {
      return examError(`Band ${grade}: enter a valid minimum and maximum between 0% and 100%, with up to two decimals.`);
    }
    seen.add(grade.toLowerCase());
    normalized.push({ grade, minPct: Number(min), maxPct: Number(max), label: text(item.label, 60).trim(), isPass: item.isPass === true });
  }
  normalized.sort((a, b) => a.minPct - b.minPct);
  const issue = bandCoverage(normalized);
  if (issue) return examError(issue);
  const actor = user.name || user.email;

  return transaction(async (connection, select) => {
    let scaleId = id;
    if (id) {
      const [scale] = await select("SELECT * FROM grading_scales WHERE id = ? FOR UPDATE", [id]);
      if (!scale || Number(scale.is_active) !== 1) return examError("Choose an active scale.", 404);
      if (user.role !== "admin" && Number(scale.created_by_id) !== user.id) return examError("This scale belongs to another staff member.", 403);
      const [locked] = await select(
        `SELECT scale_id FROM exam_grade_scales WHERE scale_id = ? AND approved = 1
         UNION ALL SELECT scale_id FROM test_grade_scales WHERE scale_id = ? AND approved = 1
         UNION ALL SELECT r.combined_scale_id FROM combined_result_scheme_rules r JOIN combined_result_schemes s ON s.id = r.scheme_id
           WHERE r.combined_scale_id = ? AND (s.approved_at IS NOT NULL OR s.status IN ('Approved','Published'))
         UNION ALL SELECT r.combined_scale_id FROM exam_final_scheme_rules r JOIN exam_final_schemes s ON s.id = r.scheme_id
           WHERE r.combined_scale_id = ? AND s.status IN ('Approved','Published') LIMIT 1`,
        [id, id, id, id],
      );
      if (locked) return examError("This scale is already approved. Create a new version to change its bands.", 409);
      await connection.query("UPDATE grading_scales SET name = ?, version = ?, description = ?, updated_at = NOW() WHERE id = ?", [name, version, description, id]);
      await connection.query("DELETE FROM grading_scale_bands WHERE scale_id = ?", [id]);
    } else {
      const [insert] = await connection.query(
        "INSERT INTO grading_scales (name, version, description, created_by, created_by_id) VALUES (?, ?, ?, ?, ?)",
        [name, version, description, actor, user.id],
      );
      scaleId = (insert as { insertId: number }).insertId;
    }

    await connection.query(
      "INSERT INTO grading_scale_bands (scale_id, grade, min_pct, max_pct, label, is_pass, sort_order) VALUES ?",
      [normalized.map((band, index) => [scaleId, band.grade, band.minPct, band.maxPct, band.label, Number(band.isPass), index])],
    );
    return NextResponse.json({ message: `${name} (${version}) saved.`, scaleId });
  });
}

async function preview(body: Record<string, unknown>, user: SessionUser, campus: string) {
  const examId = numericId(body.examId);
  const scaleId = numericId(body.scaleId);
  if (!scaleId || !Array.isArray(body.marks) || body.marks.length < 1 || body.marks.length > 30) {
    return examError("Choose a scale and enter between 1 and 30 sample marks.");
  }
  let maximum = Number(body.maxMarks);
  let pass: number | null = null;
  if (body.examId != null && !examId) return examError("Choose a valid exam.");
  if (examId) {
    const [row] = await query("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId]);
    const error = examScopeError(row, user, campus);
    if (error) return error;
    maximum = Number(row.max_marks);
    pass = Number(row.pass_marks);
  }
  if (!Number.isFinite(maximum) || maximum <= 0) return examError("A positive maximum is required.");
  const [scale] = await query(
    `SELECT id FROM grading_scales WHERE id = ? AND
       (is_active = 1 OR id IN (SELECT scale_id FROM exam_grade_scales WHERE exam_id = ?))`, [scaleId, examId],
  );
  if (!scale) return examError("Choose an available scale.", 404);
  const bands = await loadBands(query, scaleId);
  if (!bands.length) return examError("This scale has no grading bands.");

  const values = body.marks.map((mark) => String(mark ?? "").trim());
  if (!values.some(Boolean) || values.some((mark) => mark && !validMark(mark, maximum))) {
    return examError(`Enter sample marks between 0 and ${maximum}, using up to two decimals. Leave an entry blank for missing marks.`);
  }
  return NextResponse.json({ preview: values.map((mark) => evaluateExamMark(mark ? Number(mark) : null, maximum, pass, bands)) });
}

async function changeGrades(kind: string, body: Record<string, unknown>, user: SessionUser, campus: string) {
  const examId = numericId(body.examId);
  if (!examId) return examError("Choose an exam.");
  if (["approve-scale", "override-grade"].includes(kind) && user.role !== "admin") return examError("This action requires an administrator.", 403);
  const actor = user.name || user.email || "office";

  return transaction(async (connection, select) => {
    const [row] = await select("SELECT * FROM exams WHERE id = ? FOR UPDATE", [examId]);
    const error = examScopeError(row, user, campus);
    if (error) return error;
    if (Number(row.is_archived) === 1 || examGradesReadOnly(String(row.status))) {
      return examError("Grades are read-only for published, locked, or archived exams.", 409);
    }
    const [assignment] = await select("SELECT * FROM exam_grade_scales WHERE exam_id = ? FOR UPDATE", [examId]);

    if (kind === "assign-scale") {
      if (Number(assignment?.approved) === 1) return examError("The approved scale is frozen for this exam.", 409);
      const scaleId = numericId(body.scaleId);
      const [scale] = await select("SELECT name, version FROM grading_scales WHERE id = ? AND is_active = 1 FOR UPDATE", [scaleId]);
      if (!scale) return examError("Choose an active grading scale.");
      if (Number(assignment?.scale_id) === scaleId) return NextResponse.json({ message: "This scale is already assigned. Approval is pending." });
      await connection.query(
        `INSERT INTO exam_grade_scales (exam_id, scale_id, assigned_by) VALUES (?, ?, ?)
          ON DUPLICATE KEY UPDATE scale_id = VALUES(scale_id), approved = 0, approved_by = '', approved_at = NULL,
            assigned_by = VALUES(assigned_by), assigned_at = NOW()`, [examId, scaleId, actor],
      );
      return auditGradeChange(connection, examId, actor, "Grading scale assigned", `${scale.name} (${scale.version})`, "Scale assigned. Approval is pending.");
    }

    if (!assignment) return examError("Assign a grading scale first.");
    const scaleId = Number(assignment.scale_id);
    if (kind === "approve-scale") {
      if (Number(assignment.approved) === 1) return examError("This scale is already approved.", 409);
      if (body.scaleId != null && numericId(body.scaleId) !== scaleId) return examError("The assigned scale changed. Refresh and review the assignment.", 409);
      const [scale] = await select("SELECT name, version FROM grading_scales WHERE id = ? AND is_active = 1 FOR UPDATE", [scaleId]);
      if (!scale) return examError("Assign an active scale before approving.", 409);
      const issue = bandCoverage(await loadBands(select, scaleId), true);
      if (issue) return examError(issue);
      await connection.query("UPDATE exam_grade_scales SET approved = 1, approved_by = ?, approved_at = NOW() WHERE exam_id = ?", [actor, examId]);
      return auditGradeChange(connection, examId, actor, "Grading scale approved", `${scale.name} (${scale.version})`, "Grading scale approved.");
    }

    if (Number(assignment.approved) !== 1) return examError("Approve the assigned scale before saving grades.");
    const bands = await loadBands(select, scaleId);
    const exam = mapExam(row);
    const records = await loadGradeRecords(select, row);

    if (kind === "override-grade") {
      const id = numericId(body.studentId);
      const final = text(body.finalGrade, 12).trim();
      const reason = text(body.reason, 255).trim();
      const record = records.find((item) => item.id === id);
      if (!record?.mark || !record.saved) return examError("Calculate and save this student’s recorded marks first.");
      if (!reason || !bands.some((band) => band.grade === final)) return examError("Choose a grade from the approved scale and enter an override reason.");
      const student = mapStudent(record, exam, bands);
      if (student.marks === null || !student.saved) return examError("Calculate and save the student’s current marks before overriding their grade.", 409);
      await connection.query(
        "UPDATE exam_student_grades SET final_grade = ?, override_reason = ?, overridden_by = ?, overridden_at = NOW() WHERE exam_id = ? AND student_id = ?",
        [final, reason, actor, examId, id],
      );
      return auditGradeChange(connection, examId, actor, "Grade overridden", `${student.admissionNo}: ${student.calculatedGrade} → ${final} · ${reason}`, "Grade override saved.");
    }

    const recorded = records.filter((record) => record.mark);
    if (!recorded.some((record) => recordedMark(record.mark).marks !== null)) return examError("Enter numeric exam marks in Marks Entry before calculating grades.");
    const rows = recorded.map((record) => {
      const student = mapStudent(record, exam, bands);
      const override = student.overrideReason ? record.saved : undefined;
      return [examId, student.studentId, student.admissionNo, student.studentName, student.marks, exam.maxMarks,
        student.calculatedGrade, student.finalGrade, student.overrideReason, override?.overridden_by ?? "", override?.overridden_at ?? null];
    });
    await connection.query(
      `INSERT INTO exam_student_grades (exam_id, student_id, admission_no, student_name, marks, max_marks, calculated_grade,
         final_grade, override_reason, overridden_by, overridden_at) VALUES ?
       ON DUPLICATE KEY UPDATE admission_no = VALUES(admission_no), student_name = VALUES(student_name), marks = VALUES(marks),
         max_marks = VALUES(max_marks), calculated_grade = VALUES(calculated_grade), final_grade = VALUES(final_grade),
         override_reason = VALUES(override_reason), overridden_by = VALUES(overridden_by), overridden_at = VALUES(overridden_at)`, [rows],
    );
    return auditGradeChange(connection, examId, actor, "Student grades calculated", `${rows.length} student records`, "Grades calculated from Marks Entry.");
  });
}

async function auditGradeChange(connection: PoolConnection, examId: number, actor: string, event: string, note: string, message: string) {
  await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, event, actor, note.slice(0, 255)]);
  return NextResponse.json({ message });
}

function mapExam(row: ExamRow): GradeExam {
  return { id: Number(row.id), examNo: String(row.exam_no || ""), name: String(row.name || ""),
    className: String(row.class_name || ""), subjectName: String(row.subject_name || ""), campus: String(row.campus || ""),
    maxMarks: Number(row.max_marks), passMarks: Number(row.pass_marks), status: String(row.status) };
}

function mapBand(row: ExamRow): GradeBand {
  return { grade: String(row.grade), minPct: Number(row.min_pct), maxPct: Number(row.max_pct),
    label: String(row.label || ""), isPass: Number(row.is_pass) === 1 };
}

async function loadBands(select: Query, scaleId: number) {
  return (await select("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [scaleId])).map(mapBand);
}

async function loadScales(select: Query, archived: boolean, includedId = 0): Promise<ExamScale[]> {
  const scales = await select("SELECT * FROM grading_scales" + (archived ? "" : " WHERE is_active = 1 OR id = ?") + " ORDER BY name, version", archived ? [] : [includedId]);
  if (!scales.length) return [];
  const bands = await select("SELECT * FROM grading_scale_bands WHERE scale_id IN (?) ORDER BY min_pct, max_pct, id", [scales.map((scale) => scale.id)]);
  return scales.map((scale) => ({
    id: Number(scale.id), name: String(scale.name), version: String(scale.version), description: String(scale.description || ""),
    isActive: Number(scale.is_active) === 1, bands: bands.filter((band) => Number(band.scale_id) === Number(scale.id)).map(mapBand),
  }));
}

async function loadGradeRecords(select: Query, exam: ExamRow) {
  const [roster, marks, saved] = await Promise.all([
    loadExamRoster(select, exam),
    select("SELECT student_id, obtained, entry_status FROM exam_marks WHERE exam_id = ?", [exam.id]),
    select("SELECT * FROM exam_student_grades WHERE exam_id = ?", [exam.id]),
  ]);
  const byStudent = (rows: ExamRow[]) => new Map(rows.map((row) => [Number(row.student_id), row]));
  const markById = byStudent(marks);
  const savedById = byStudent(saved);
  const rosterIds = new Set(roster.map((row) => Number(row.id)));
  const historical = saved.filter((row) => !rosterIds.has(Number(row.student_id))).map((row) => ({
    id: row.student_id, admission_no: row.admission_no, full_name: row.student_name, section: "",
  }));
  return [...roster, ...historical].map((row) => ({
    id: Number(row.id), admissionNo: String(row.admission_no || ""), name: String(row.full_name || ""),
    section: String(row.section || ""), mark: rosterIds.has(Number(row.id)) ? markById.get(Number(row.id)) : undefined,
    saved: savedById.get(Number(row.id)),
  }));
}

function mapStudent(record: Awaited<ReturnType<typeof loadGradeRecords>>[number], exam: GradeExam, bands: GradeBand[]): GradeStudent {
  const previous = record.saved;
  const live = recordedMark(record.mark);
  const marks = record.mark ? live.marks : previous?.marks == null ? null : Number(previous.marks);
  const raw = evaluateExamMark(marks, exam.maxMarks, exam.passMarks, bands);
  const legacy = !record.mark && Boolean(previous);
  const calculated = legacy ? String(previous?.calculated_grade || "—") : raw.grade;
  const override = legacy ? String(previous?.override_reason ? previous.final_grade || "" : "") : activeExamOverride(previous, marks, exam.maxMarks, bands);
  return {
    studentId: record.id, admissionNo: record.admissionNo, studentName: record.name, section: record.section, marks,
    status: legacy ? "Saved record" : live.status, percentage: raw.percentage, calculatedGrade: calculated,
    finalGrade: override || (legacy ? String(previous?.final_grade || calculated) : calculated),
    overrideReason: override ? String(previous?.override_reason || "") : "", recorded: Boolean(record.mark),
    saved: Boolean(previous && (legacy || ((previous.marks == null ? null : Number(previous.marks)) === marks &&
      Number(previous.max_marks) === exam.maxMarks && previous.calculated_grade === calculated))),
  };
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value).slice(0, 19) :
    new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", dateStyle: "short", timeStyle: "short" }).format(date);
}
