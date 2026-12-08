import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examError, examRows, loadExamRoster, type ExamRow } from "@/lib/exam-workflow";
import { activeExamOverride, evaluateExamMark, examGradesReadOnly, recordedMark, type GradeBand } from "@/lib/exam-grades";
import { text } from "@/lib/fee-rules";
import { reportCsvCell } from "@/lib/report-format";
import type { ExamReport, ExamReportDetail, ExamReportFilters, ExamReportHistory, ExamReportRow, ExamReportStudent, ExamReportSummary } from "@/lib/exam-report-types";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
type Compiled = { exam: ExamReportRow; students: ExamReportStudent[] };
const limit = 250;
const historyLimit = 100;
const recheckEvent = "Recheck requested (revised version)";
const examSource = " FROM exams e LEFT JOIN exam_mark_submissions s ON s.exam_id = e.id";
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const schoolDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const asText = (value: unknown) => String(value ?? "");
const percent = (count: number, total: number) => total ? Math.round(count / total * 10000) / 100 : null;
const asDate = (value: unknown) => value instanceof Date ? schoolDate.format(value) : asText(value).slice(0, 10);
const asTime = (value: unknown) => value instanceof Date ? clock.format(value) : asText(value);

function response(data: unknown) {
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);

  const { searchParams } = new URL(request.url);
  const id = Number(searchParams.get("examId"));
  if (searchParams.has("examId") && (!Number.isSafeInteger(id) || id < 1)) return examError("Choose a valid exam.");
  const exportType = searchParams.get("export");
  if (exportType && user.role !== "admin") return examError("Only administrators can export exam reports.", 403);
  if (exportType && !(id ? ["students", "history"].includes(exportType) : exportType === "summary")) return examError("Choose a valid report export.");
  const mode = searchParams.get("outcome") ?? "all";
  if (mode !== "all" && mode !== "published" && mode !== "recheck") return examError("Choose a valid outcome filter.");
  const filters: ExamReportFilters = {
    outcome: mode, session: text(searchParams.get("session"), 120).trim(),
    className: text(searchParams.get("className"), 120).trim(), subject: text(searchParams.get("subject"), 150).trim(),
    search: text(searchParams.get("search"), 160).trim(),
  };
  const campus = campusFromCookie(request);
  const where = " WHERE e.is_archived = 0" + (campus ? " AND e.campus = ?" : "") + (user.role === "admin" ? "" : " AND e.created_by_id = ?");
  const scope = [...(campus ? [campus] : []), ...(user.role === "admin" ? [] : [user.id])];
  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q: Query = (sql, values) => examRows(connection, sql, values);
      if (id) {
        const [record] = await q("SELECT e.*, s.version AS marks_version" + examSource + where + " AND e.id = ?", [...scope, id]);
        if (!record) return examError("This exam is unavailable in the current report scope.", 404);
        const [detail] = await compile(q, [record]);
        if (exportType === "students") return studentCsv(detail);
        const { history, historyCapped } = await readHistory(q, detail, exportType === "history" ? undefined : historyLimit);
        if (exportType === "history") return historyCsv(detail.exam, history);
        return response({ ...detail, history, historyCapped } satisfies ExamReportDetail);
      }

      const clauses: string[] = [];
      const values = [...scope];
      const fields = [
        ["e.academic_year_name", filters.session], ["e.class_name", filters.className], ["e.subject_name", filters.subject],
      ];
      for (const [column, selected] of fields) {
        if (selected) { clauses.push(column + " = ?"); values.push(selected); }
      }
      if (filters.search) {
        clauses.push("LOCATE(?, CONCAT_WS(' ', e.name, e.exam_no)) > 0");
        values.push(filters.search);
      }
      if (mode === "published") clauses.push("e.status IN ('Published','Locked')");
      if (mode === "recheck") {
        clauses.push("(s.version > 1 OR EXISTS (SELECT 1 FROM exam_events a WHERE a.exam_id = e.id AND a.event = ?))");
        values.push(recheckEvent);
      }
      const filtered = where + (clauses.length ? " AND " + clauses.join(" AND ") : "");
      const records = await q(
        "SELECT e.*, s.version AS marks_version" + examSource + filtered + " ORDER BY e.assessment_date DESC, e.id DESC LIMIT ?",
        [...values, limit + 1],
      );
      const compiled = await compile(q, records.slice(0, limit));
      const report = aggregate(compiled);
      if (exportType === "summary") return summaryCsv(report.rows, report.summary);
      const options = await q("SELECT DISTINCT e.academic_year_name, e.class_name, e.subject_name FROM exams e" + where, scope);
      const unique = (key: string) => [...new Set(options.map((row) => asText(row[key])).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      return response({
        ...report, options: { sessions: unique("academic_year_name"), classes: unique("class_name"), subjects: unique("subject_name") },
        canExport: user.role === "admin", capped: records.length > limit,
      } satisfies ExamReport);
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Exam report lookup failed", error);
    return examError("Exam reports could not be loaded.", 500);
  }
}

async function approvedGrading(q: Query, ids: number[]) {
  if (!ids.length) return { assignments: new Map<number, number>(), scales: new Map<number, GradeBand[]>(), overrides: new Map<string, ExamRow>() };
  const assigned = await q(`SELECT a.exam_id, a.scale_id FROM exam_grade_scales a
    JOIN (SELECT exam_id, MAX(id) AS latest FROM exam_grade_scales WHERE exam_id IN (?) GROUP BY exam_id) last ON last.latest = a.id
    WHERE a.approved = 1`, [ids]);
  const assignments = new Map(assigned.map((row) => [Number(row.exam_id), Number(row.scale_id)]));
  const scales = new Map<number, GradeBand[]>();
  const overrides = new Map<string, ExamRow>();
  if (assignments.size) {
    const [bands, saved] = await Promise.all([
      q("SELECT scale_id, grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id IN (?) ORDER BY min_pct, max_pct, id", [[...new Set(assignments.values())]]),
      q("SELECT exam_id, student_id, marks, max_marks, final_grade, override_reason FROM exam_student_grades WHERE exam_id IN (?) AND override_reason <> ''", [[...assignments.keys()]]),
    ]);
    for (const band of bands) {
      const id = Number(band.scale_id);
      const rows = scales.get(id) ?? [];
      rows.push({ grade: asText(band.grade), minPct: Number(band.min_pct), maxPct: Number(band.max_pct), isPass: Number(band.is_pass) === 1, label: "" });
      scales.set(id, rows);
    }
    for (const grade of saved) overrides.set(`${grade.exam_id}:${grade.student_id}`, grade);
  }
  return { assignments, scales, overrides };
}

async function compile(q: Query, records: ExamRow[]): Promise<Compiled[]> {
  if (!records.length) return [];
  const ids = records.map((exam) => Number(exam.id));
  const [marks, eventCounts, grading] = await Promise.all([
    q("SELECT exam_id, student_id, obtained, entry_status FROM exam_marks WHERE exam_id IN (?)", [ids]),
    q("SELECT exam_id, COUNT(*) AS count FROM exam_events WHERE exam_id IN (?) AND event = ? GROUP BY exam_id", [ids, recheckEvent]),
    approvedGrading(q, records.filter((exam) => examGradesReadOnly(asText(exam.status))).map((exam) => Number(exam.id))),
  ]);
  const markMap = new Map(marks.map((entry) => [`${entry.exam_id}:${entry.student_id}`, entry]));
  const rechecks = new Map(eventCounts.map((entry) => [Number(entry.exam_id), Number(entry.count)]));
  const rosters = new Map<string, Promise<ExamRow[]>>();
  return Promise.all(records.map(async (record) => {
    const id = Number(record.id), maxMarks = Number(record.max_marks) || 0;
    const key = JSON.stringify([record.academic_year_name, record.class_name, record.section_names, record.campus]);
    let roster = rosters.get(key);
    if (!roster) {
      roster = loadExamRoster(q, record);
      rosters.set(key, roster);
    }
    const released = examGradesReadOnly(asText(record.status));
    const bands = grading.scales.get(grading.assignments.get(id) ?? 0) ?? [];
    const counts = { entered: 0, completed: 0, missing: 0, absent: 0, exempt: 0, withheld: 0, passed: 0, failed: 0 };
    const students = (await roster).map((student) => {
      const studentId = Number(student.id);
      const markKey = `${id}:${studentId}`;
      const { marks: value, status } = recordedMark(markMap.get(markKey));
      counts.completed += Number(status !== "Not entered");
      counts.missing += Number(status === "Not entered");
      counts.absent += Number(status === "Absent");
      counts.exempt += Number(status === "Exempt");
      counts.withheld += Number(status === "Withheld");
      counts.entered += Number(value !== null);
      let result = status;
      let grade = "";
      let percentage: number | null = null;
      if (released && value !== null && maxMarks > 0) {
        const evaluated = evaluateExamMark(value, maxMarks, Number(record.pass_marks), bands);
        percentage = evaluated.percentage;
        grade = activeExamOverride(grading.overrides.get(markKey), value, maxMarks, bands) || evaluated.grade;
        result = evaluated.subjectPass ? "Pass" : "Fail";
        counts.passed += Number(result === "Pass");
        counts.failed += Number(result === "Fail");
      }
      return {
        id: studentId, name: asText(student.full_name), admission: asText(student.admission_no), roll: asText(student.roll_number),
        section: asText(student.section), marks: value, percentage, grade, result,
      };
    });
    const version = Number(record.marks_version) || 1;
    return { students, exam: {
      id, maxMarks, version, released, name: asText(record.name), reference: asText(record.exam_no), date: asDate(record.assessment_date),
      status: asText(record.status), session: asText(record.academic_year_name), className: asText(record.class_name),
      subject: asText(record.subject_name), campus: asText(record.campus), roster: students.length,
      ...counts, passRate: percent(counts.passed, counts.passed + counts.failed), rechecks: Math.max(rechecks.get(id) ?? 0, version - 1),
    } };
  }));
}

function aggregate(compiled: Compiled[]) {
  const counts = { exams: compiled.length, published: 0, roster: 0, completed: 0, missing: 0, absent: 0, exempt: 0, withheld: 0, evaluated: 0, passed: 0, failed: 0 };
  const grades = new Map<string, number>();
  const subjects = new Map<string, { exams: number; evaluated: number; passed: number; points: number }>();
  for (const { exam, students } of compiled) {
    counts.roster += exam.roster;
    counts.completed += exam.completed;
    counts.missing += exam.missing;
    counts.absent += exam.absent;
    counts.exempt += exam.exempt;
    counts.withheld += exam.withheld;
    if (!exam.released) continue;
    counts.published++;
    counts.passed += exam.passed;
    counts.failed += exam.failed;
    counts.evaluated += exam.passed + exam.failed;
    const subject = exam.subject || "Unassigned subject";
    const current = subjects.get(subject) ?? { exams: 0, evaluated: 0, passed: 0, points: 0 };
    current.exams++;
    for (const student of students) {
      if (student.percentage === null) continue;
      const grade = student.grade === "—" || !student.grade ? "Ungraded" : student.grade;
      grades.set(grade, (grades.get(grade) ?? 0) + 1);
      current.evaluated++;
      current.passed += Number(student.result === "Pass");
      current.points += student.percentage;
    }
    subjects.set(subject, current);
  }
  const summary = { ...counts, passRate: percent(counts.passed, counts.evaluated), completion: percent(counts.completed, counts.roster) };
  return {
    summary, rows: compiled.map((entry) => entry.exam),
    subjects: [...subjects].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => ({
      name, exams: group.exams, evaluated: group.evaluated, passed: group.passed,
      passRate: percent(group.passed, group.evaluated),
      average: group.evaluated ? Math.round(group.points / group.evaluated * 100) / 100 : null,
    })),
    grades: [...grades].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([name, count]) => ({ name, count })),
  };
}

async function readHistory(q: Query, detail: Compiled, rowLimit?: number) {
  const id = detail.exam.id;
  const limitSql = rowLimit === undefined ? "" : " LIMIT ?";
  const limitParams = rowLimit === undefined ? [] : [rowLimit + 1];
  const [events, changes] = await Promise.all([
    q("SELECT id, actor, note, happened_at FROM exam_events WHERE exam_id = ? AND event = ? ORDER BY happened_at DESC, id DESC" + limitSql, [id, recheckEvent, ...limitParams]),
    detail.students.length ? q(`SELECT id, student_id, old_obtained, new_obtained, old_status, new_status, reason, actor, version, changed_at
      FROM exam_mark_changes WHERE exam_id = ? AND version > 1 AND student_id IN (?) ORDER BY changed_at DESC, id DESC` + limitSql,
    [id, detail.students.map((student) => student.id), ...limitParams]) : [],
  ]);
  const students = new Map(detail.students.map((student) => [student.id, student]));
  const changesAndEvents = [
    ...events.map((row) => ({ when: new Date(asText(row.happened_at)).getTime(), entry: {
      id: Number(row.id), kind: "event", date: asTime(row.happened_at), actor: asText(row.actor), title: "Recheck requested", note: asText(row.note),
    } satisfies ExamReportHistory })),
    ...changes.map((row) => {
      const student = students.get(Number(row.student_id));
      const value = (status: unknown, marks: unknown) => student?.result === "Withheld" || status === "Withheld"
        ? "Withheld" : marks == null ? asText(status) || "Not entered" : String(Number(marks));
      return { when: new Date(asText(row.changed_at)).getTime(), entry: {
        id: Number(row.id), kind: "change", date: asTime(row.changed_at), actor: asText(row.actor),
        title: `${student?.name || "Student"} · v${row.version}`,
        note: `${value(row.old_status, row.old_obtained)} → ${value(row.new_status, row.new_obtained)}${row.reason ? " · " + row.reason : ""}`,
      } satisfies ExamReportHistory };
    }),
  ].sort((a, b) => b.when - a.when || a.entry.kind.localeCompare(b.entry.kind) || b.entry.id - a.entry.id);
  return {
    history: changesAndEvents.slice(0, rowLimit).map(({ entry }) => entry),
    historyCapped: rowLimit !== undefined && changesAndEvents.length > rowLimit,
  };
}

type Cell = string | number | null;
function csv(title: string, fields: string[], rows: Cell[][]) {
  const content = [fields, ...rows].map((row) => row.map((value) => typeof value === "number" ? String(value) : reportCsvCell(value ?? "")).join(",")).join("\r\n");
  return new Response("\uFEFF" + content, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="${title}.csv"`,
  } });
}

function slug(exam: ExamReportRow) {
  return exam.reference.replace(/[^a-zA-Z0-9_-]/g, "-") || String(exam.id);
}

function summaryCsv(rows: ExamReportRow[], summary: ExamReportSummary) {
  return csv("exam-report-summary", ["Source", "Exam", "Code", "Date", "Session", "Class", "Subject", "Campus", "Status", "Marks version",
    "Roster", "Completed", "Missing", "Absent", "Exempt", "Withheld", "Official evaluated", "Passed", "Failed", "Official pass rate (%)", "Rechecks"], [
    ...rows.map((e): Cell[] => ["Exam", e.name, e.reference, e.date, e.session, e.className, e.subject, e.campus, e.status, e.version,
      e.roster, e.completed, e.missing, e.absent, e.exempt, e.withheld, e.released ? e.passed + e.failed : null,
      e.released ? e.passed : null, e.released ? e.failed : null, e.passRate, e.rechecks]),
    ["Exam", "Total", null, null, null, null, null, null, null, null, summary.roster, summary.completed, summary.missing, summary.absent,
      summary.exempt, summary.withheld, summary.evaluated, summary.passed, summary.failed, summary.passRate, rows.reduce((sum, row) => sum + row.rechecks, 0)],
  ]);
}

function studentCsv({ exam, students }: Compiled) {
  return csv(`exam-${slug(exam)}-students`, ["Source", "Exam", "Publication status", "Marks version", "Student", "Admission", "Section", "Roll",
    "Marks", "Maximum", "Official percentage", "Official grade", "Result or entry status"],
  students.map((s) => ["Exam", exam.name, exam.status, exam.version, s.name, s.admission, s.section, s.roll, s.marks, exam.maxMarks, s.percentage, s.grade, s.result]));
}

function historyCsv(exam: ExamReportRow, history: ExamReportHistory[]) {
  return csv(`exam-${slug(exam)}-recheck-history`, ["Source", "Exam", "Date", "Type", "Entry", "Actor", "Detail"],
    history.map((row) => ["Exam", exam.name, row.date, row.kind, row.title, row.actor, row.note]));
}

