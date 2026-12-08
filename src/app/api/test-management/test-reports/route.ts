import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { text } from "@/lib/fee-rules";
import { markPercentage, testGradeLookups } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";
import type { TestReport, TestReportFilters, TestReportRow, TestReportStudent } from "@/lib/test-report-types";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const limit = 500;
const normalized = (value: unknown) => String(value ?? "").trim().toLowerCase();
const rate = (numerator: number, denominator: number) => denominator ? markPercentage(numerator, denominator) : null;
const average = (sum: number, count: number) => count ? Math.round(sum / count * 100) / 100 : null;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const testId = Number(searchParams.get("testId"));
  if (searchParams.has("testId") && (!Number.isSafeInteger(testId) || testId < 1)) {
    return NextResponse.json({ error: "Choose a valid test." }, { status: 400 });
  }

  const campus = campusFromCookie(request);
  const scope = ["is_archived = 0"];
  const params: unknown[] = [];
  if (user.role !== "admin") { scope.push("created_by_id = ?"); params.push(user.id); }
  if (campus) { scope.push("campus = ?"); params.push(campus); }
  const scopedWhere = " FROM tests WHERE " + scope.join(" AND ");

  try {
    if (testId) {
      const [test] = await query("SELECT *" + scopedWhere + " AND id = ?", [...params, testId]);
      if (!test) return NextResponse.json({ error: "This test is unavailable in the current report scope." }, { status: 404 });
      const [{ test: result, students }] = await compileReports([test], campus, true);
      return NextResponse.json({ test: result, students });
    }

    const applied = {
      test: text(searchParams.get("test"), 150).trim(),
      term: text(searchParams.get("term"), 40).trim(),
      className: text(searchParams.get("className"), 60).trim(),
      subjectName: text(searchParams.get("subjectName"), 120).trim(),
      status: text(searchParams.get("status"), 20).trim(),
    };
    const columns: Record<Exclude<keyof TestReportFilters, "test">, string> = {
      term: "term", className: "class_name", subjectName: "subject_name", status: "status",
    };
    const conditions = [];
    const values = [...params];
    for (const key of Object.keys(columns) as (keyof typeof columns)[]) {
      if (applied[key]) {
        conditions.push(columns[key] + " = ?");
        values.push(applied[key]);
      }
    }
    if (applied.test) {
      conditions.push("LOCATE(?, CONCAT_WS(' ', name, test_no)) > 0");
      values.push(applied.test);
    }

    const filteredWhere = scopedWhere + (conditions.length ? " AND " + conditions.join(" AND ") : "");
    const [tests, options] = await Promise.all([
      query("SELECT *" + filteredWhere + " ORDER BY assessment_date DESC, id DESC LIMIT ?", [...values, limit + 1]),
      query("SELECT DISTINCT term, class_name, subject_name, status" + scopedWhere, params),
    ]);
    const summaries = await compileReports(tests.slice(0, limit), campus);
    const distinct = (key: string) => Array.from(new Set(options.map((row) => String(row[key] ?? "")).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const subjects = new Map<string, { tests: number; entered: number; pass: number; sum: number; count: number }>();
    const grades = new Map<string, number>();
    const totals = { published: 0, entered: 0, missing: 0, pass: 0 };
    const perTest = summaries.map(({ test, sum, count }) => {
      const subject = subjects.get(test.subjectName) ?? { tests: 0, entered: 0, pass: 0, sum: 0, count: 0 };
      subject.tests++;
      subject.entered += test.enteredCount;
      subject.pass += test.passCount;
      subject.sum += sum;
      subject.count += count;
      subjects.set(test.subjectName, subject);
      totals.published += Number(test.status === "Published");
      totals.entered += test.enteredCount;
      totals.missing += test.missingCount;
      totals.pass += test.passCount;
      for (const [grade, entries] of Object.entries(test.gradeDistribution)) {
        grades.set(grade, (grades.get(grade) ?? 0) + entries);
      }
      return test;
    });

    return NextResponse.json({
      filters: { terms: distinct("term"), classes: distinct("class_name"), subjects: distinct("subject_name"), statuses: distinct("status") },
      applied,
      summary: {
        totalTests: perTest.length, publishedTests: totals.published, missingMarks: totals.missing,
        evaluatedStudents: totals.entered, passCount: totals.pass, overallPassRate: rate(totals.pass, totals.entered),
        gradeDistribution: Object.fromEntries(grades),
      },
      perTest,
      subjectPerformance: Array.from(subjects, ([subject, row]) => ({
        subject, tests: row.tests, entered: row.entered, pass: row.pass,
        passRate: rate(row.pass, row.entered), avgPercentage: average(row.sum, row.count),
      })).sort((a, b) => a.subject.localeCompare(b.subject)),
      truncated: tests.length > limit,
      userRole: user.role,
    } satisfies TestReport & { userRole: string });
  } catch (error) {
    console.error("Test reports GET failed", error);
    return NextResponse.json({ error: "Reports could not be loaded." }, { status: 500 });
  }
}

async function compileReports(tests: Row[], campus: string, includeStudents = false) {
  if (!tests.length) return [];
  const ids = tests.map((test) => Number(test.id));
  const classes = Array.from(new Set(tests.map((test) => String(test.class_name ?? ""))));
  const [roster, marks, grading] = await Promise.all([
    query(`SELECT id, full_name, admission_no, roll_number, grade, section, campus FROM students
      WHERE status = 'Active' AND grade IN (?)${campus ? " AND campus = ?" : ""}
      ORDER BY COALESCE(NULLIF(roll_number, ''), 'zz'), full_name, id`, [classes, ...(campus ? [campus] : [])]),
    query("SELECT test_id, student_id, obtained, entry_status FROM test_marks WHERE test_id IN (?)", [ids]),
    testGradeLookups(query, ids),
  ]);
  const classesWithStudents = new Map<string, Row[]>();
  for (const student of roster) {
    const grade = normalized(student.grade);
    const group = classesWithStudents.get(grade) ?? [];
    group.push(student);
    classesWithStudents.set(grade, group);
  }
  const marksByTest = new Map<number, Map<number, Row>>();
  for (const mark of marks) {
    const id = Number(mark.test_id);
    const group = marksByTest.get(id) ?? new Map<number, Row>();
    group.set(Number(mark.student_id), mark);
    marksByTest.set(id, group);
  }

  return tests.map((test) => {
    const id = Number(test.id);
    const sections = new Set(String(test.section_names ?? "").split(",").map(normalized).filter(Boolean));
    const testCampus = normalized(test.campus);
    const max = Number(test.max_marks) || 0;
    const passMarks = Number(test.pass_marks) || 0;
    const entries = { Pass: 0, Fail: 0, Missing: 0, Absent: 0, Exempt: 0, Withheld: 0 };
    const gradeDistribution = new Map<string, number>();
    const testMarks = marksByTest.get(id);
    const gradeLookup = grading.get(id);
    let sum = 0;
    let count = 0;
    let rosterCount = 0;
    const students: TestReportStudent[] = [];

    for (const student of classesWithStudents.get(normalized(test.class_name)) ?? []) {
      if (!sections.has(normalized(student.section)) || (testCampus && normalized(student.campus) !== testCampus)) continue;
      rosterCount++;
      const studentId = Number(student.id);
      const mark = testMarks?.get(studentId);
      const special = specialMarkStatuses.find((status) => status === mark?.entry_status);
      const marks = special || mark?.obtained == null ? null : Number(mark.obtained);
      const result = special ?? (marks === null ? "Missing" : marks >= passMarks ? "Pass" : "Fail");
      const percentage = marks !== null && max > 0 ? markPercentage(marks, max) : null;
      const grade = gradeLookup?.gradeOf(percentage, studentId) ?? "—";
      entries[result]++;
      if (percentage !== null) {
        sum += percentage;
        count++;
        gradeDistribution.set(grade, (gradeDistribution.get(grade) ?? 0) + 1);
      }
      if (includeStudents) students.push({
        id: studentId, name: String(student.full_name ?? ""), admissionNo: String(student.admission_no ?? ""),
        rollNumber: String(student.roll_number ?? ""), section: String(student.section ?? ""), result, marks, percentage, grade,
      });
    }

    const enteredCount = entries.Pass + entries.Fail;
    const row: TestReportRow = {
      id, testNo: String(test.test_no ?? ""), name: String(test.name ?? ""), className: String(test.class_name ?? ""),
      subjectName: String(test.subject_name ?? ""), term: String(test.term ?? ""), campus: String(test.campus ?? ""),
      assessmentDate: fmtDate(test.assessment_date), status: String(test.status ?? ""), rosterCount,
      enteredCount, missingCount: entries.Missing, absentCount: entries.Absent, exemptCount: entries.Exempt,
      withheldCount: entries.Withheld, passCount: entries.Pass, failCount: entries.Fail, passRate: rate(entries.Pass, enteredCount),
      avgPercentage: average(sum, count), gradeDistribution: Object.fromEntries(gradeDistribution),
    };
    return { test: row, students, sum, count };
  });
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  const pad = (part: number) => String(part).padStart(2, "0");
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}
