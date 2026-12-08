import { calculateFinalResults } from "@/lib/final-exam-results";
import { loadExamRoster } from "@/lib/exam-workflow";
import { testGradeLookup } from "@/lib/test-grading";
import { summarizeTestRemarks } from "@/lib/test-remarks";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Grades & Reports (PRD) — the published-results hub.
 *
 *   "Student/parent published results hub: child*, session*, term*,
 *    test/exam/final result choose > subjects, grades, remarks and
 *    permitted position view > download official marksheet.
 *    Draft/withheld results na dikhayein. Recheck request button ho to
 *    reason/deadline submit > examiner workflow, direct marks edit nahi.
 *    Is screen ka source Test/Exam Management ke same approved result
 *    snapshots hon."
 *
 * Contract:
 *  - READ-ONLY over the SAME rows Test/Exam Management wrote. Nothing here
 *    can create, change or delete a mark — `test_marks` / `exam_marks` are
 *    only ever read.
 *  - Only Published / Locked results are returned, so a Draft test never
 *    leaks through this screen.
 *  - A Withheld result is listed as withheld WITHOUT its numbers: the fact
 *    is visible, the marks are not.
 *  - Test, exam, and final positions come from published ranking runs.
 *  - Recheck is a REQUEST, not an edit: reason + deadline in, examiner
 *    workflow out. The examiner may only add a note and a status.
 */

type Rows = Record<string, unknown>[];

const qq = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([r]) => r as Rows);

const OFFICIAL = ["Published", "Locked"];
const parentScope = `EXISTS (SELECT 1 FROM parent_student_links link
  JOIN parent_child_permissions permission ON permission.parent_id = link.parent_id AND permission.admission_no = link.admission_no
  WHERE link.parent_id = ? AND link.admission_no = s.admission_no AND permission.can_view_results = 1)`;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const studentId = Number(url.searchParams.get("studentId")) || 0;
    const session = text(url.searchParams.get("session"), 60).trim();
    const term = text(url.searchParams.get("term"), 40).trim();
    const resultType = text(url.searchParams.get("resultType"), 20).trim();
    const sourceId = Number(url.searchParams.get("sourceId")) || 0;
    const role = user.role;

    /* ---------- shared filter options ---------- */
    const students = (await qq(
      `SELECT id, admission_no, full_name, grade, section, campus FROM students s WHERE status = 'Active'
         ${role === "parent" ? "AND " + parentScope : ""}
         ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name LIMIT 500`,
      role === "parent" ? [user.id] : [],
    )) as Rows;
    if (role === "parent" && studentId && !students.some((row) => Number(row.id) === studentId)) {
      return NextResponse.json({ error: "This student is outside your account." }, { status: 403 });
    }
    const options = {
      students: (students as Rows[number][]).map((s) => ({
        id: Number(s.id),
        admissionNo: String(s.admission_no || ""),
        fullName: String(s.full_name || ""),
        grade: String(s.grade || ""),
        section: String(s.section || ""),
      })),
      sessions: await distinct("academic_year_name"),
      terms: await distinct("term"),
    };

    if (sourceId && resultType) {
      if (!studentId) return NextResponse.json({ error: "Select a child to open a result." }, { status: 400 });
      const payload = await detail({ studentId, resultType, sourceId });
      if (payload && "error" in payload) {
        return NextResponse.json({ error: payload.error }, { status: payload.status });
      }
      return NextResponse.json({ ...payload, userRole: role });
    }

    const student = studentId ? students.find((s) => Number(s.id) === studentId) : null;
    if (studentId && !student) return NextResponse.json({ error: "That child no longer exists." }, { status: 404 });

    /* one query per mark table instead of one per result */
    const withheldTests = studentId
      ? new Set(((await qq("SELECT test_id FROM test_marks WHERE student_id = ? AND entry_status = 'Withheld'", [studentId])) as Rows).map((r) => Number(r.test_id)))
      : new Set<number>();
    const examMarks = studentId ? await qq("SELECT exam_id, entry_status FROM exam_marks WHERE student_id = ?", [studentId]) : [];
    const examsWithMarks = new Map(examMarks.map((row) => [Number(row.exam_id), row.entry_status]));

    const tests = (await qq(
      `SELECT id, test_no, name, class_name, section_names, subject_name, academic_year_name, term, campus,
              assessment_date, status
         FROM tests WHERE is_archived = 0 AND status IN ('Published','Locked')
        ORDER BY assessment_date DESC, id DESC LIMIT 300`,
    )) as Rows;
    const exams = (await qq(
      `SELECT e.id, e.exam_no, e.name, e.class_name, e.section_names, e.subject_name, e.academic_year_name, e.term,
              e.assessment_date, e.status, e.campus, a.status AS session_status
         FROM exams e LEFT JOIN academic_years a ON a.name = e.academic_year_name
        WHERE e.is_archived = 0 AND e.status IN ('Published','Locked')
        ORDER BY e.assessment_date DESC, e.id DESC LIMIT 300`,
    )) as Rows;
    const schemes = (await qq(
      `SELECT s.id, s.scheme_no, s.name, s.class_name, s.academic_year_name, s.term, s.campus, s.status, s.updated_at,
              a.status AS session_status
         FROM exam_final_schemes s LEFT JOIN academic_years a ON a.name = s.academic_year_name
        WHERE s.status = 'Published' ORDER BY s.id DESC LIMIT 100`,
    )) as Rows;

    const inClass = (className: string, sectionNames: string) => {
      if (!student) return true;
      if (String(student.grade) !== className) return false;
      const secs = String(sectionNames || "").split(",").map((x) => x.trim()).filter(Boolean);
      return !secs.length || secs.includes(String(student.section));
    };

    /* `visible` keeps class/section scoping out of the payload rows */
    const list: ResultRow[] = [];
    const visible = new Set<string>();
    const push = (row: ResultRow, inScope: boolean) => {
      list.push(row);
      if (inScope) visible.add(row.key);
    };
    for (const t of tests as Rows[number][]) {
      push({
        key: `Test-${t.id}`, resultType: "Test", sourceId: Number(t.id), code: String(t.test_no || ""),
        name: String(t.name || ""), className: String(t.class_name || ""), subjectName: String(t.subject_name || ""),
        session: String(t.academic_year_name || ""), term: String(t.term || ""), date: fmtDate(t.assessment_date),
        status: String(t.status || ""), withheld: withheldTests.has(Number(t.id)),
      }, inClass(String(t.class_name || ""), String(t.section_names || "")) && (!student || !t.campus || t.campus === student.campus));
    }
    const enrollments = new Map(student ? (await qq("SELECT session_name, class_name, section_name, campus FROM student_enrollments WHERE admission_no = ?", [student.admission_no]))
      .map((row) => [String(row.session_name), row] as const) : []);
    const inSession = (source: Rows[number], useSections = false) => {
      if (!student) return true;
      const enrollment = enrollments.get(String(source.academic_year_name || ""));
      if (!enrollment && source.academic_year_name && source.session_status !== "Active") return false;
      if ((enrollment ? enrollment.class_name : student.grade) !== source.class_name ||
        (source.campus && source.campus !== (enrollment?.campus || student.campus))) return false;
      return !useSections || String(source.section_names || "").split(",").map((name) => name.trim().toLowerCase()).includes(
        String(enrollment?.section_name ?? student.section).toLowerCase(),
      );
    };
    for (const e of exams) {
      push({
        key: `Exam-${e.id}`, resultType: "Exam", sourceId: Number(e.id), code: String(e.exam_no || ""),
        name: String(e.name || ""), className: String(e.class_name || ""), subjectName: String(e.subject_name || ""),
        session: String(e.academic_year_name || ""), term: String(e.term || ""), date: fmtDate(e.assessment_date),
        status: String(e.status || ""), withheld: examsWithMarks.get(Number(e.id)) === "Withheld",
      }, examsWithMarks.has(Number(e.id)) || inSession(e, true));
    }
    const withheldFinals = new Set(studentId ? (await qq(
      `SELECT DISTINCT i.scheme_id FROM exam_final_scheme_items i
        LEFT JOIN exam_marks e ON i.source_type = 'Exam' AND e.exam_id = i.source_id AND e.student_id = ?
        LEFT JOIN test_marks t ON i.source_type = 'Test' AND t.test_id = i.source_id AND t.student_id = ?
       WHERE e.entry_status = 'Withheld' OR t.entry_status = 'Withheld'`, [studentId, studentId],
    )).map((row) => Number(row.scheme_id)) : []);
    for (const s of schemes) {
      push({
        key: `Final-${s.id}`, resultType: "Final", sourceId: Number(s.id), code: String(s.scheme_no || ""),
        name: String(s.name || ""), className: String(s.class_name || ""), subjectName: "All subjects",
        session: String(s.academic_year_name || ""), term: String(s.term || ""), date: fmtDate(s.updated_at),
        status: String(s.status || ""), withheld: withheldFinals.has(Number(s.id)),
      }, inSession(s));
    }

    const results = list
      .filter((r) => (!session || r.session === session) && (!term || r.term === term) && (!resultType || r.resultType === resultType))
      .filter((r) => student ? visible.has(r.key) : role !== "parent");

    const rechecks = studentId
      ? ((await qq("SELECT * FROM result_recheck_requests WHERE student_id = ? ORDER BY id DESC LIMIT 100", [studentId])) as Rows).map(mapRecheck)
      : [];

    return NextResponse.json({
      options,
      applied: { studentId, session, term, resultType },
      results,
      summary: {
        published: results.length,
        tests: results.filter((r) => r.resultType === "Test").length,
        exams: results.filter((r) => r.resultType === "Exam").length,
        finals: results.filter((r) => r.resultType === "Final").length,
        withheld: results.filter((r) => r.withheld).length,
        rechecks: rechecks.length,
      },
      rechecks,
      userRole: role,
    });
  } catch (err) {
    console.error("grades-and-reports GET failed", err);
    return NextResponse.json({ error: "Results could not be loaded." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/* detail: one published result for one child                          */
/* ------------------------------------------------------------------ */

async function detail({ studentId, resultType, sourceId }: { studentId: number; resultType: string; sourceId: number }) {
  const students = (await qq(
    "SELECT id, admission_no, full_name, roll_number, section, grade, campus, gender, date_of_birth, guardian_name FROM students WHERE id = ?",
    [studentId],
  )) as Rows;
  const student = students[0] as Rows[number] | undefined;
  if (!student) return { error: "That child no longer exists.", status: 404 };

  const child = {
    studentId: Number(student.id),
    admissionNo: String(student.admission_no || ""),
    fullName: String(student.full_name || ""),
    rollNumber: String(student.roll_number || ""),
    section: String(student.section || ""),
    grade: String(student.grade || ""),
    gender: String(student.gender || ""),
    dateOfBirth: student.date_of_birth ? fmtDate(student.date_of_birth) : "",
    guardianName: String(student.guardian_name || ""),
  };

  if (resultType === "Test" || resultType === "Exam") {
    const table = resultType === "Test" ? "tests" : "exams";
    const key = resultType === "Test" ? "test_id" : "exam_id";
    const markTable = resultType === "Test" ? "test_marks" : "exam_marks";
    const remarkTable = resultType === "Test" ? "test_remarks" : "exam_remarks";

    const rows = (await qq(`SELECT * FROM ${table} WHERE id = ?`, [sourceId])) as Rows;
    const src = rows[0] as Rows[number] | undefined;
    if (!src || Number(src.is_archived) === 1) return { error: "That result no longer exists.", status: 404 };
    if (!OFFICIAL.includes(String(src.status))) {
      return { error: `Only published results are shown here (this one is ${String(src.status)}).`, status: 403 };
    }

    const marks = (await qq(`SELECT * FROM ${markTable} WHERE ${key} = ? AND student_id = ?`, [sourceId, studentId])) as Rows;
    const mark = marks[0] as Rows[number] | undefined;
    const remarks = await qq(`SELECT class_remarks, strengths, improvements, entered_by FROM ${remarkTable}
      WHERE ${key} = ? AND student_id = ? AND status = 'Approved' ORDER BY id`, [sourceId, studentId]);
    const [examEnrollment] = resultType === "Exam" ? await loadExamRoster(qq, src, [studentId]) : [];
    if (resultType === "Exam" && !mark && !examEnrollment) {
      return { error: "This result does not belong to the selected student.", status: 404 };
    }
    if (resultType === "Test" && !mark && !remarks.length) {
      const sections = String(src.section_names || "").split(",").map((item) => item.trim()).filter(Boolean);
      if (src.class_name !== student.grade || (sections.length && !sections.includes(String(student.section))) ||
          (src.campus && src.campus !== student.campus)) return { error: "This result does not belong to the selected student.", status: 404 };
    }

    const obtained = mark && mark.obtained !== null && mark.obtained !== undefined ? Number(mark.obtained) : null;
    const entryStatus = mark && mark.entry_status ? String(mark.entry_status) : obtained === null ? "Not Entered" : "Entered";
    const withheld = entryStatus === "Withheld";
    const feedback = summarizeTestRemarks(withheld ? [] : resultType === "Test" ? remarks : remarks.slice(0, 1));
    const max = Number(src.max_marks) || 0;
    const pass = Number(src.pass_marks) || 0;
    const pct = obtained !== null && max > 0 ? round2((obtained / max) * 100) : null;
    const grade = withheld ? "—" : resultType === "Test"
      ? (await testGradeLookup(qq, sourceId)).gradeOf(pct, studentId)
      : gradeOf(pct, await bandsFor(resultType, sourceId));
    const outcome = withheld ? "Withheld" : obtained === null ? "—" : obtained >= pass ? "Pass" : "Fail";
    const code = String(resultType === "Test" ? src.test_no : src.exam_no) || "";
    const date = fmtDate(src.assessment_date);

    return {
      student: examEnrollment ? { ...child, grade: String(src.class_name || ""), section: String(examEnrollment.section || ""), rollNumber: String(examEnrollment.roll_number || "") } : child,
      kind: resultType,
      meta: {
        code,
        name: String(src.name || ""),
        className: String(src.class_name || ""),
        subjectName: String(src.subject_name || ""),
        session: String(src.academic_year_name || ""),
        term: String(src.term || ""),
        campus: String(src.campus || ""),
        date,
        status: String(src.status || ""),
        maxMarks: max,
        passMarks: pass,
      },
      isOfficial: true,
      withheld,
      verificationCode: `${code}-V${sourceId}-${date.replace(/-/g, "")}`,
      subjects: [
        {
          subjectName: String(src.subject_name || ""),
          obtained: withheld ? null : obtained,
          maxMarks: max,
          passMarks: pass,
          percentage: withheld ? null : pct,
          grade,
          entryStatus,
          result: outcome,
          remarks: feedback.classRemarks,
          strengths: feedback.strengths,
          improvements: feedback.improvements,
        },
      ],
      totals: { obtained: withheld ? null : obtained, maxMarks: max, percentage: withheld ? null : pct, grade, result: outcome },
      rules: null,
      position: resultType === "Exam" ? await examPosition(sourceId, studentId) : withheld ? null : await testPosition(sourceId, studentId),
      excludedComponents: [],
    };
  }

  if (resultType === "Final") return finalDetail(sourceId, studentId, child);
  return { error: "Unknown result type.", status: 400 };
}

/** Final result = the approved scheme's own components, aggregated once. */
async function finalDetail(schemeId: number, studentId: number, child: Record<string, unknown>) {
  const scRows = (await qq("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
  const scheme = scRows[0] as Rows[number] | undefined;
  if (!scheme) return { error: "That result no longer exists.", status: 404 };
  if (String(scheme.status) !== "Published") {
    return { error: `Only published results are shown here (this one is ${String(scheme.status)}).`, status: 403 };
  }

  const { rows, rules } = await calculateFinalResults(qq, scheme, { releasedOnly: true });
  const final = rows.find((row) => row.studentId === studentId);
  if (!final) return { error: "This result does not belong to the selected student.", status: 404 };
  const withheld = final.result === "Withheld";
  const [remark] = withheld ? [] : await qq(
    `SELECT overall_progress, final_comment, promotion_recommendation, marksheet_ref FROM exam_final_remarks
     WHERE scheme_id = ? AND student_id = ? AND status = 'Approved'`, [schemeId, studentId],
  );
  const finalRemark = remark ? {
    overallProgress: String(remark.overall_progress || ""), finalComment: String(remark.final_comment || ""),
    promotionRecommendation: String(remark.promotion_recommendation || "Not Applicable"), marksheetRef: String(remark.marksheet_ref || ""),
  } : null;
  const components = withheld ? [] : final.detail.filter((component) =>
    component.status !== "Not applicable" && component.status !== "Source unavailable");
  const subjects = components.map((component) => ({
    subjectName: component.subject && component.examName !== component.subject
      ? component.subject + " · " + component.examName : component.examName,
    obtained: component.obtained,
    maxMarks: component.maxMarks,
    passMarks: component.passMarks,
    percentage: component.pct,
    grade: "—",
    entryStatus: component.status,
    result: component.pass === null ? "—" : component.pass ? "Pass" : "Fail",
    remarks: "",
    strengths: "",
    improvements: "",
  }));
  const [holder] = final.finalPercentage === null ? [] : await qq(
    `SELECT position_no, tie_note, eligible_count FROM exam_final_position_holders
     WHERE scheme_id = ? AND student_id = ? AND status = 'Published'
       AND version = (SELECT MAX(version) FROM exam_final_position_holders WHERE scheme_id = ? AND status = 'Published')
     LIMIT 1`, [schemeId, studentId, schemeId],
  );
  const position = holder ? {
    positionNo: Number(holder.position_no), of: Number(holder.eligible_count), tieNote: String(holder.tie_note || ""),
  } : null;

  const code = String(scheme.scheme_no || "");
  const date = fmtDate(scheme.updated_at);
  const max = subjects.reduce((sum, subject) => sum + subject.maxMarks, 0);
  const rawMarks = subjects.length && subjects.every((subject) => subject.obtained !== null)
    ? subjects.reduce((sum, subject) => sum + (subject.obtained ?? 0), 0) : null;
  return {
    student: { ...child, section: final.section, rollNumber: final.rollNumber, grade: String(scheme.class_name || "") },
    kind: "Final",
    meta: {
      code,
      name: String(scheme.name || ""),
      className: String(scheme.class_name || ""),
      subjectName: "All subjects",
      session: String(scheme.academic_year_name || ""),
      term: String(scheme.term || ""),
      campus: String(scheme.campus || ""),
      date,
      status: String(scheme.status || ""),
      maxMarks: max,
      passMarks: 0,
    },
    isOfficial: true,
    withheld,
    verificationCode: `${code}-V${schemeId}-${date.replace(/-/g, "")}`,
    rules,
    finalRemark,
    subjects,
    totals: {
      obtained: final.finalPercentage === null ? null : rawMarks,
      maxMarks: max,
      percentage: final.finalPercentage,
      grade: final.grade,
      result: final.result,
    },
    position,
    excludedComponents: withheld ? [] : final.detail.filter((component) =>
      ["Exempt", "Not applicable", "Source unavailable"].includes(component.status))
      .map((component) => ({ name: component.examName, reason: component.status })),
  };
}

/* ------------------------------------------------------------------ */
/* POST: recheck request (submit) + examiner workflow (no mark edits)  */
/* ------------------------------------------------------------------ */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "recheck") {
      const studentId = Number(body.studentId) || 0;
      const resultType = text(body.resultType, 10);
      const sourceId = Number(body.sourceId) || 0;
      const sourceName = text(body.sourceName, 150);
      const subjectName = text(body.subjectName, 120);
      const obtainedMarks = text(body.obtainedMarks, 20);
      const reason = text(body.reason, 500).trim();
      const deadline = text(body.deadline, 20);

      if (!studentId) return NextResponse.json({ error: "Select a child." }, { status: 400 });
      if (!sourceId || !["Test", "Exam", "Final"].includes(resultType)) return NextResponse.json({ error: "Select a result." }, { status: 400 });
      if (!reason) return NextResponse.json({ error: "A reason is required for a recheck request." }, { status: 400 });
      if (!deadline) return NextResponse.json({ error: "A recheck deadline is required." }, { status: 400 });
      if (Number.isNaN(new Date(deadline).getTime())) return NextResponse.json({ error: "The deadline is not a valid date." }, { status: 400 });

      const students = await qq(`SELECT id, admission_no, full_name FROM students s WHERE id = ?
        ${user.role === "parent" ? "AND " + parentScope : ""}`, user.role === "parent" ? [studentId, user.id] : [studentId]);
      const st = students[0] as Rows[number] | undefined;
      if (!st) return NextResponse.json({ error: "That child no longer exists." }, { status: 404 });

      /* duplicate prevention: one open request per result + subject */
      const open = (await qq(
        `SELECT request_no FROM result_recheck_requests
          WHERE student_id = ? AND result_type = ? AND source_id = ? AND subject_name = ?
            AND status IN ('Submitted','Under Review')`,
        [studentId, resultType, sourceId, subjectName],
      )) as Rows;
      if (open[0]) return NextResponse.json({ error: `Recheck request ${String(open[0].request_no)} is already open for this result.` }, { status: 409 });

      const seq = (await qq("SELECT request_no FROM result_recheck_requests ORDER BY id DESC LIMIT 1")) as Rows;
      const lastNo = String((seq[0] as Rows[number] | undefined)?.request_no ?? "");
      const n = parseInt(lastNo.split("-").pop() || "0", 10) + 1;
      const requestNo = `RCR-${new Date().getFullYear()}-${String(n).padStart(4, "0")}`;

      await qq(
        `INSERT INTO result_recheck_requests
           (request_no, student_id, admission_no, student_name, result_type, source_id, source_name, subject_name,
            obtained_marks, reason, deadline, status, submitted_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,'Submitted',?)`,
        [requestNo, studentId, String(st.admission_no || ""), String(st.full_name || ""), resultType, sourceId, sourceName, subjectName, obtainedMarks, reason, deadline, actor],
      );
      await qq("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, "result recheck requested", `${requestNo} · ${resultType} ${sourceId} · ${subjectName}`]);
      return NextResponse.json({ message: `Recheck request ${requestNo} submitted to the examiner.`, requestNo });
    }

    if (kind === "review") {
      if (user.role !== "admin") return NextResponse.json({ error: "Only the examiner / administrator can action a recheck." }, { status: 403 });
      const id = Number(body.id) || 0;
      const status = text(body.status, 20);
      const note = text(body.note, 500).trim();
      if (!id) return NextResponse.json({ error: "No request selected." }, { status: 400 });
      if (!["Under Review", "Completed", "Rejected"].includes(status)) return NextResponse.json({ error: "Unknown recheck status." }, { status: 400 });
      if (!note) return NextResponse.json({ error: "An examiner note is required." }, { status: 400 });

      const rows = (await qq("SELECT id, request_no, status FROM result_recheck_requests WHERE id = ?", [id])) as Rows;
      const r = rows[0] as Rows[number] | undefined;
      if (!r) return NextResponse.json({ error: "That recheck request no longer exists." }, { status: 404 });
      if (!["Submitted", "Under Review"].includes(String(r.status))) {
        return NextResponse.json({ error: `Request ${String(r.request_no)} is already ${String(r.status)} — it cannot be reopened.` }, { status: 409 });
      }

      await qq("UPDATE result_recheck_requests SET status = ?, examiner_note = ?, handled_by = ?, handled_at = NOW() WHERE id = ?", [status, note, actor, id]);
      await qq("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, `result recheck ${status.toLowerCase()}`, `${String(r.request_no)} · ${note}`]);
      return NextResponse.json({ message: `Request ${String(r.request_no)} marked ${status}. Marks were not changed.` });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("grades-and-reports POST failed", err);
    return NextResponse.json({ error: "The recheck action could not be completed." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

type ResultRow = {
  key: string; resultType: string; sourceId: number; code: string; name: string; className: string;
  subjectName: string; session: string; term: string; date: string; status: string; withheld: boolean;
};

async function distinct(column: "academic_year_name" | "term") {
  const rows = (await qq(
    `SELECT DISTINCT ${column} AS v FROM tests WHERE is_archived = 0 AND ${column} <> ''
      UNION SELECT DISTINCT ${column} FROM exams WHERE is_archived = 0 AND ${column} <> ''
      ORDER BY v`,
  )) as Rows;
  return (rows as Rows[number][]).map((r) => String(r.v ?? ""));
}

async function bandsFor(type: "Test" | "Exam", sourceId: number) {
  const link = type === "Test" ? "test_grade_scales" : "exam_grade_scales";
  const col = type === "Test" ? "test_id" : "exam_id";
  const linkRows = (await qq(`SELECT scale_id FROM ${link} WHERE ${col} = ? ORDER BY id DESC LIMIT 1`, [sourceId])) as Rows;
  const scaleId = Number((linkRows[0] as Rows[number] | undefined)?.scale_id ?? 0);
  if (!scaleId) return [] as Rows;
  return (await qq("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [scaleId])) as Rows;
}

async function testPosition(testId: number, studentId: number) {
  const [holder] = await qq(
    `SELECT position_no, tie_note, eligible_count FROM test_position_holders
     WHERE test_id = ? AND student_id = ? AND status = 'Published'
       AND version = (SELECT MAX(version) FROM test_position_holders WHERE test_id = ? AND status = 'Published')
     LIMIT 1`,
    [testId, studentId, testId],
  );
  return holder ? {
    positionNo: Number(holder.position_no),
    of: Number(holder.eligible_count),
    tieNote: String(holder.tie_note || ""),
  } : null;
}
/** Published positions only — the permitted view, never recomputed here. */
async function examPosition(examId: number, studentId: number) {
  const rows = (await qq(
    `SELECT * FROM exam_position_holders WHERE exam_id = ? AND student_id = ? AND status = 'Published'
      ORDER BY version DESC, position_no LIMIT 1`,
    [examId, studentId],
  )) as Rows;
  const h = rows[0] as Rows[number] | undefined;
  if (!h) return null;
  return {
    positionNo: Number(h.position_no),
    version: Number(h.version),
    tieNote: String(h.tie_note || ""),
    eligibleCount: Number(h.eligible_count) || 0,
    publishedAt: h.published_at ? fmtDateTime(h.published_at) : "",
  };
}

function gradeOf(pct: number | null, bands: Rows) {
  if (pct === null) return "—";
  const band = (bands as Rows[number][]).find((b) => pct >= Number(b.min_pct) && pct <= Number(b.max_pct));
  return band ? String(band.grade) : "—";
}

function mapRecheck(v: Rows[number]) {
  return {
    id: Number(v.id),
    requestNo: String(v.request_no || ""),
    resultType: String(v.result_type || ""),
    sourceId: Number(v.source_id) || 0,
    sourceName: String(v.source_name || ""),
    subjectName: String(v.subject_name || ""),
    reason: String(v.reason || ""),
    deadline: v.deadline ? fmtDate(v.deadline) : "",
    status: String(v.status || ""),
    examinerNote: String(v.examiner_note || ""),
    submittedBy: String(v.submitted_by || ""),
    handledBy: String(v.handled_by || ""),
    handledAt: v.handled_at ? fmtDateTime(v.handled_at) : "",
    createdAt: v.created_at ? fmtDateTime(v.created_at) : "",
  };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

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
