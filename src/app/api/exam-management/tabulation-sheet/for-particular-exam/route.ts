import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { text } from "@/lib/fee-rules";
import { reportCsvCell } from "@/lib/report-format";
import { activeExamOverride, evaluateExamMark, recordedMark, type GradeBand } from "@/lib/exam-grades";
import { examError, examRows, loadExamRoster, type ExamRow } from "@/lib/exam-workflow";
import type { TabulationExam, TabulationRow, TabulationSheet, TabulationSnapshot } from "@/lib/exam-tabulation";
import type { SessionUser } from "@/lib/session";

type Rows = ExamRow[];
type Query = (sql: string, params?: unknown[]) => Promise<Rows>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Rows);
const readyForTabulation = ["Marks Open", "Under Review", "Approved", "Published", "Locked"];
const positiveId = (id: number) => Number.isSafeInteger(id) && id > 0;
const timeZone = "Asia/Karachi";
const localTime = (date: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(date);

const coordinatorIdentity = `EXISTS (SELECT 1 FROM staff a WHERE a.status IN ('Active', 'Probation')
  AND a.email COLLATE utf8mb4_unicode_ci = ? AND TRIM(CONCAT_WS(' ', a.first_name, a.last_name)) COLLATE utf8mb4_unicode_ci = e.coordinator COLLATE utf8mb4_unicode_ci
  AND (a.campus = e.campus OR a.campus = ''))`;

function selectedScope(user: SessionUser, campus: string) {
  const owner = user.role === "admin" ? "" : " AND (e.created_by_id = ? OR " + coordinatorIdentity + ")";
  return {
    sql: (campus ? " AND e.campus = ?" : "") + owner,
    params: [...(campus ? [campus] : []), ...(user.role === "admin" ? [] : [user.id, user.email])],
  };
}

function canApprove(exam: ExamRow, user: SessionUser) {
  return user.role === "admin" || Boolean(Number(exam.is_coordinator));
}

async function examFor(q: Query, id: number, user: SessionUser, campus: string, lock = false) {
  const scope = selectedScope(user, campus);
  const [exam] = await q(`SELECT e.*, ${coordinatorIdentity} AS is_coordinator FROM exams e WHERE e.id = ?${scope.sql}${lock ? " FOR UPDATE" : ""}`,
    [user.email, id, ...scope.params]);
  return exam as ExamRow | undefined;
}

async function sheetFor(q: Query, id: number, user: SessionUser, campus: string) {
  const scope = selectedScope(user, campus);
  const [sheet] = await q("SELECT s.*, e.campus FROM exam_tabulation_sheets s JOIN exams e ON e.id = s.exam_id WHERE s.id = ?" + scope.sql,
    [id, ...scope.params]);
  return sheet as ExamRow | undefined;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const examId = Number(searchParams.get("examId"));
  const sheetId = Number(searchParams.get("sheetId"));
  if ((searchParams.has("examId") && !positiveId(examId)) || (searchParams.has("sheetId") && !positiveId(sheetId))) return examError("Choose a valid exam or sheet.");

  try {
    if (sheetId) {
      const sheet = await sheetFor(query, sheetId, user, campus);
      if (!sheet) return examError("This sheet is unavailable in the current scope.", 404);
      const exam = sheet.status === "Draft" ? await examFor(query, Number(sheet.exam_id), user, campus) : undefined;
      const editable = Boolean(exam && !Number(exam.is_archived) && readyForTabulation.includes(String(exam.status)));
      return NextResponse.json({ sheet: mapSheet(sheet), snapshot: readSnapshot(sheet), canExport: user.role === "admin",
        canApprove: Boolean(exam && editable && canApprove(exam, user)), canRefresh: editable });
    }
    if (examId) {
      const exam = await examFor(query, examId, user, campus);
      if (!exam || Number(exam.is_archived)) return examError("This exam is unavailable in the current scope.", 404);
      if (!readyForTabulation.includes(String(exam.status))) return examError("Open marks entry for this exam before tabulating results.", 409);
      const [preview, sheets] = await Promise.all([
        computeSheet(query, exam),
        query("SELECT *, ? AS campus FROM exam_tabulation_sheets WHERE exam_id = ? ORDER BY version DESC, id DESC", [exam.campus, examId]),
      ]);
      return NextResponse.json({
        exam: mapExam(exam), preview: preview.snapshot, sheets: sheets.map(mapSheet),
        canApprove: canApprove(exam, user), canGenerate: true,
        scaleName: preview.scaleName, scaleApproved: preview.scaleApproved,
      });
    }
    const scope = selectedScope(user, campus);
    const [exams, sheets] = await Promise.all([
      query("SELECT e.* FROM exams e WHERE e.is_archived = 0 AND e.status IN (?)" + scope.sql +
        " ORDER BY e.assessment_date DESC, e.id DESC LIMIT 300", [readyForTabulation, ...scope.params]),
      query("SELECT s.*, e.campus FROM exam_tabulation_sheets s JOIN exams e ON e.id = s.exam_id WHERE 1=1" + scope.sql +
        " ORDER BY s.id DESC LIMIT 100", scope.params),
    ]);
    const mapped = sheets.map(mapSheet);
    return NextResponse.json({
      exams: exams.map(mapExam), sheets: mapped, userRole: user.role,
      summary: {
        drafts: mapped.filter((row) => row.status === "Draft").length, official: mapped.filter((row) => row.status === "Official").length,
        missingPending: mapped.filter((row) => row.status === "Draft" && row.missingCount > 0).length,
        supplementary: mapped.filter((row) => row.examType === "Supplementary").length, total: mapped.length,
      },
    });
  } catch (error) {
    console.error("Exam tabulation lookup failed", error);
    return examError("Sheets could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const campus = campusFromCookie(request);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Choose a valid tabulation action.");
  const kind = text(body.kind, 20);
  const sheetId = Number(body.sheetId);
  const examId = Number(body.examId);

  try {
    if (kind === "export") {
      if (user.role !== "admin") return examError("Export is limited to administrators.", 403);
      if (!positiveId(sheetId)) return examError("Choose a sheet to export.");
      const row = await sheetFor(query, sheetId, user, campus);
      if (!row) return examError("This sheet is unavailable in the current scope.", 404);
      const snapshot = readSnapshot(row);
      if (!snapshot) return examError("This sheet has no saved rows.");
      const sheet = mapSheet(row);
      const header = "Sheet,Exam,Type,Component/Subject,AdmissionNo,Name,Section,Roll,Obtained,Max,Percent,Grade,Status,Missing,Result,SheetStatus,Version";
      const csv = [header, ...snapshot.rows.map((student) => [
        sheet.sheetNo, sheet.examName, sheet.examType, sheet.subjectName, student.admissionNo, student.fullName, student.section,
        student.rollNumber, student.obtained ?? "", sheet.maxMarks, student.percentage ?? "", student.grade,
        student.entryStatus ?? (student.obtained === null ? "NotEntered" : "Entered"), student.missing ? "YES" : "NO",
        student.result, sheet.status, sheet.version,
      ].map((value) => typeof value === "number" ? value : reportCsvCell(value)).join(","))].join("\r\n");
      return NextResponse.json({ filename: `${sheet.sheetNo}-${sheet.examNo || sheet.examId}.csv`, csv });
    }
    if (kind !== "generate-draft" && kind !== "approve-sheet") return examError("Unknown tabulation action.");
    if (!(kind === "generate-draft" ? positiveId(examId) : positiveId(sheetId))) return examError("Choose a valid exam or sheet.");

    const target = kind === "approve-sheet" ? await sheetFor(query, sheetId, user, campus) : undefined;
    if (kind === "approve-sheet" && !target) return examError("This sheet is unavailable in the current scope.", 404);
    const id = target ? Number(target.exam_id) : examId;
    const connection = await db.getConnection();
    const select: Query = (sql, params) => examRows(connection, sql, params);
    const lock = "exam-tabulation:" + (process.env.DB_NAME || "").slice(0, 43);
    let acquired = false;

    try {
      if (kind === "generate-draft") {
        const [result] = await select("SELECT GET_LOCK(?, 5) AS acquired", [lock]);
        acquired = Number(result.acquired) === 1;
        if (!acquired) return examError("Another draft is being saved. Try again shortly.", 409);
      }
      await connection.beginTransaction();
      const exam = await examFor(select, id, user, campus, true);
      if (!exam || Number(exam.is_archived)) return examError("This exam is unavailable in the current scope.", 404);
      if (!readyForTabulation.includes(String(exam.status))) return examError("Open marks entry for this exam before tabulating results.", 409);
      const actor = user.name || user.email || "office";

      if (kind === "approve-sheet") {
        if (!canApprove(exam, user)) return examError("Only the exam coordinator or an administrator may approve this sheet.", 403);
        const [sheet] = await select("SELECT * FROM exam_tabulation_sheets WHERE id = ? FOR UPDATE", [sheetId]);
        if (!sheet || sheet.status !== "Draft") return examError("Only a draft sheet can be approved.", 409);
        const draft = readSnapshot(sheet);
        const { snapshot: current } = await computeSheet(select, exam);
        if (!draft || !draft.rows.length || sheetMetadata(exam).some((value, index) => String(value) !== String(sheetMetadata(sheet, true)[index])) ||
          !sameSnapshot(draft, current)) {
          return examError("Marks, grades, or exam details changed. Refresh the draft and review it before approval.", 409);
        }
        await connection.query("UPDATE exam_tabulation_sheets SET status = 'Official', approved_by = ?, approved_by_id = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ?", [actor, user.id, sheetId]);
        await writeEvent(connection, id, "Tabulation sheet approved", actor, `${sheet.sheet_no} · v${sheet.version}`);
        await connection.commit();
        return NextResponse.json({ message: `${sheet.sheet_no} is official. The approved rows are frozen.`, sheetId });
      }

      const { snapshot } = await computeSheet(select, exam);
      if (!snapshot.rows.length) return examError("There are no students in this exam’s roster.", 409);
      const [last] = await select("SELECT * FROM exam_tabulation_sheets WHERE exam_id = ? ORDER BY version DESC, id DESC LIMIT 1 FOR UPDATE", [id]);
      const values = [...sheetMetadata(exam), snapshot.total, snapshot.entered, snapshot.missing, snapshot.passCount, snapshot.failCount, JSON.stringify(snapshot)];
      const assignments = "exam_no=?, exam_name=?, exam_type=?, class_name=?, section_names=?, subject_name=?, max_marks=?, pass_marks=?, coordinator=?, row_count=?, entered_count=?, missing_count=?, pass_count=?, fail_count=?, data_snapshot=?";
      if (last?.status === "Draft") {
        await connection.query("UPDATE exam_tabulation_sheets SET " + assignments + ", updated_at=NOW() WHERE id=?", [...values, last.id]);
        await writeEvent(connection, id, "Tabulation draft refreshed", actor, String(last.sheet_no));
        await connection.commit();
        return NextResponse.json({ message: "Draft sheet refreshed with the latest marks.", sheetId: Number(last.id) });
      }

      const year = new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(new Date());
      const prefix = `EBS-${year}-`;
      const [prior] = await select("SELECT sheet_no FROM exam_tabulation_sheets WHERE sheet_no LIKE ? ORDER BY id DESC LIMIT 1", [prefix + "%"]);
      const index = Number(String(prior?.sheet_no || "").match(/(\d+)$/)?.[1] || 0) + 1;
      const sheetNo = prefix + String(index).padStart(6, "0");
      const [inserted] = await connection.query(`INSERT INTO exam_tabulation_sheets SET ${assignments},
        sheet_no=?, exam_id=?, status='Draft', version=?, parent_sheet_id=?, created_by=?, created_by_id=?`,
      [...values, sheetNo, id, last ? Number(last.version) + 1 : 1, last?.id ?? null, actor, user.id]);
      await writeEvent(connection, id, "Tabulation draft generated", actor, sheetNo);
      await connection.commit();
      return NextResponse.json({ message: `${sheetNo} saved as a draft.`, sheetId: (inserted as { insertId: number }).insertId });
    } finally {
      try {
        await connection.rollback();
        if (acquired) await connection.query("SELECT RELEASE_LOCK(?)", [lock]);
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Exam tabulation action failed", error);
    return examError("The tabulation action could not be completed.", 500);
  }
}

function writeEvent(connection: Awaited<ReturnType<typeof db.getConnection>>, id: number, event: string, actor: string, note: string) {
  return connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [id, event, actor, note]);
}

function sheetMetadata(row: ExamRow, fromSheet = false) {
  return [String(row.exam_no || ""), String((fromSheet ? row.exam_name : row.name) || ""), String(row.exam_type || ""),
    String(row.class_name || ""), String(row.section_names || ""), String(row.subject_name || ""),
    Number(row.max_marks) || 0, Number(row.pass_marks) || 0, String(row.coordinator || "")];
}

function readSnapshot(row: ExamRow) {
  return row.data_snapshot ? JSON.parse(String(row.data_snapshot)) as TabulationSnapshot : null;
}

function sameSnapshot(a: TabulationSnapshot, b: TabulationSnapshot) {
  const comparable = (value: TabulationSnapshot) => [value.scale, value.scaleApproved, value.component, value.examType, value.rows.map((row) => [
    row.studentId, row.admissionNo, row.fullName, row.rollNumber, row.section, row.obtained,
    row.entryStatus, row.percentage, row.grade, row.result, row.missing,
  ])];
  return JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
}

function mapExam(e: ExamRow): TabulationExam {
  return {
    id: Number(e.id), examNo: String(e.exam_no || ""), name: String(e.name || ""),
    className: String(e.class_name || ""), sectionNames: String(e.section_names || ""), subjectName: String(e.subject_name || ""),
    maxMarks: Number(e.max_marks) || 0, passMarks: Number(e.pass_marks) || 0,
    assessmentDate: e.assessment_date instanceof Date ? new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" }).format(e.assessment_date) : String(e.assessment_date ?? "").slice(0, 10),
    status: String(e.status || ""), examType: String(e.exam_type || ""), coordinator: String(e.coordinator || ""), campus: String(e.campus || ""),
  };
}

function mapSheet(s: ExamRow): TabulationSheet {
  return {
    id: Number(s.id), sheetNo: String(s.sheet_no || ""), examId: Number(s.exam_id), examNo: String(s.exam_no || ""),
    examName: String(s.exam_name || ""), examType: String(s.exam_type || ""), className: String(s.class_name || ""),
    sectionNames: String(s.section_names || ""), subjectName: String(s.subject_name || ""), campus: String(s.campus || ""),
    maxMarks: Number(s.max_marks) || 0, passMarks: Number(s.pass_marks) || 0, coordinator: String(s.coordinator || ""),
    rowCount: Number(s.row_count) || 0, enteredCount: Number(s.entered_count) || 0, missingCount: Number(s.missing_count) || 0,
    passCount: Number(s.pass_count) || 0, failCount: Number(s.fail_count) || 0, status: s.status === "Official" ? "Official" : "Draft",
    version: Number(s.version) || 1, parentSheetId: Number(s.parent_sheet_id) || null, approvedBy: String(s.approved_by || ""),
    approvedAt: s.approved_at instanceof Date ? localTime(s.approved_at) : String(s.approved_at || ""), createdBy: String(s.created_by || ""),
    hasSnapshot: Boolean(s.data_snapshot),
  };
}

/* live computation for one exam: roster x marks x approved assigned scale */
async function computeSheet(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, e: Record<string, unknown>) {
  const roster = await loadExamRoster(q, e);
  const marks = (await q("SELECT * FROM exam_marks WHERE exam_id = ?", [Number(e.id)])) as Rows;
  /* grade scale assigned to THIS exam; grades require coordinator-approved assignment */
  const scaleRow = (await q("SELECT * FROM exam_grade_scales WHERE exam_id = ? ORDER BY id DESC LIMIT 1", [Number(e.id)])) as Rows;
  const assign = scaleRow[0] as Record<string, unknown> | undefined;
  const scaleApproved = Boolean(assign && Number(assign.approved) === 1);
  let scaleName = "";
  let bands: GradeBand[] = [];
  const overrides = new Map<number, Record<string, unknown>>();
  if (assign && scaleApproved) {
    const scale = (await q("SELECT name, version FROM grading_scales WHERE id = ?", [Number(assign.scale_id)])) as Rows;
    scaleName = scale[0] ? `${String((scale[0] as Record<string, unknown>).name)} ${String((scale[0] as Record<string, unknown>).version)}` : "";
    bands = ((await q("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [Number(assign.scale_id)])) as Rows)
      .map((band) => ({ grade: String(band.grade), minPct: Number(band.min_pct), maxPct: Number(band.max_pct), label: "", isPass: Number(band.is_pass) === 1 }));
    const saved = await q("SELECT student_id, marks, max_marks, final_grade, override_reason FROM exam_student_grades WHERE exam_id = ? AND override_reason <> ''", [Number(e.id)]) as Rows;
    for (const record of saved) overrides.set(Number(record.student_id), record);
  } else if (assign) {
    const scale = (await q("SELECT name, version FROM grading_scales WHERE id = ?", [Number(assign.scale_id)])) as Rows;
    scaleName = scale[0] ? `${String((scale[0] as Record<string, unknown>).name)} ${String((scale[0] as Record<string, unknown>).version)} (assigned, not approved)` : "";
  }
  const marksByStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
  const rows: TabulationRow[] = (roster as Rows[number][]).map((r) => {
    const m = marksByStudent.get(Number(r.id));
    const max = Number(e.max_marks) || 0;
    const { marks: obtained, status } = recordedMark(m);
    const entryStatus = status === "Entered" || status === "Not entered" ? null : status;
    const evaluated = evaluateExamMark(obtained, max, Number(e.pass_marks), bands);
    const missing = obtained === null && !entryStatus;
    return {
      studentId: Number(r.id),
      admissionNo: String(r.admission_no || ""),
      fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""),
      section: String(r.section || ""),
      obtained,
      entryStatus,
      percentage: evaluated.percentage,
      grade: activeExamOverride(overrides.get(Number(r.id)), obtained, max, bands) || evaluated.grade,
      result: entryStatus ? entryStatus : obtained === null ? "Not Entered" : obtained >= Number(e.pass_marks) ? "Pass" : "Fail",
      missing,
    };
  });
  return {
    snapshot: {
      rows,
      total: rows.length,
      entered: rows.filter((x) => x.obtained !== null).length,
      missing: rows.filter((x) => x.missing).length,
      passCount: rows.filter((x) => x.result === "Pass").length,
      failCount: rows.filter((x) => x.result === "Fail").length,
      specialCount: rows.filter((x) => ["Absent", "Exempt", "Withheld"].includes(x.result)).length,
      scale: scaleName,
      scaleApproved,
      examType: String(e.exam_type || ""),
      component: String(e.subject_name || ""),
      generatedAt: localTime(new Date()),
    } satisfies TabulationSnapshot,
    scaleName,
    scaleApproved,
  };
}

