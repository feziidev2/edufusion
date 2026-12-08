import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { bandCoverage, frozenTestGrades, markPercentage } from "@/lib/test-grading";

/**
 * Test Management > Assign Grades (For Particular Test) (PRD).
 *
 *   "Test select > grading scale choose/create (grade, minimum/
 *    maximum percentage, label, pass/fail) > overlapping/gap ranges
 *    validate > sample marks preview > approve scale. Manual grade
 *    override restricted with reason; calculated percentage unchanged."
 *
 * Contract:
 *  - A grading scale has bands: grade, min%, max%, label, pass/fail.
 *    Bands must cover 0..100 with no gaps and no overlaps; grades
 *    unique within a scale.
 *  - One scale per test (test_grade_scales). Assign allowed until the
 *    test is Published/Locked; approve freezes it.
 *  - Sample marks preview computes grade from the chosen scale without
 *    persisting anything.
 *  - Manual override changes final_grade only; percentage and
 *    calculated_grade stay intact, with reason + actor + timestamp.
 *  - NO delete: scales are archived.
 */

type Row = Record<string, unknown>;
type Rows = Row[];
const specialStatuses = ["Absent", "Exempt", "Withheld"];
const markSql = `SELECT m.student_id, m.obtained, m.entry_status, s.admission_no, s.full_name
                   FROM test_marks m LEFT JOIN students s ON s.id = m.student_id`;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    const testId = Number(url.searchParams.get("testId")) || 0;
    const scaleId = Number(url.searchParams.get("scaleId")) || 0;
    const archived = url.searchParams.get("archived") === "1";

    /* ---- options: tests + scales ---- */
    const [tests, scales, bands] = await Promise.all([
      q(`SELECT id, test_no, name, class_name, subject_name, max_marks, status, is_archived FROM tests
          ${user.role === "admin" ? "" : "WHERE created_by_id = ?"} ORDER BY assessment_date DESC, id DESC`, user.role === "admin" ? [] : [user.id]),
      q("SELECT id, name, version, description, is_active, created_by, created_at FROM grading_scales ORDER BY name, version"),
      q("SELECT * FROM grading_scale_bands ORDER BY scale_id, sort_order, min_pct"),
    ]);

    const bandsByScale = new Map<number, Row[]>();
    for (const b of bands as Rows) {
      const sid = Number(b.scale_id);
      if (!bandsByScale.has(sid)) bandsByScale.set(sid, []);
      bandsByScale.get(sid)!.push(b);
    }
    const scaleList = (scales as Rows).map((s) => ({
      id: Number(s.id),
      name: String(s.name),
      version: String(s.version),
      description: String(s.description || ""),
      isActive: Number(s.is_active) === 1,
      createdBy: String(s.created_by || ""),
      createdAt: String(s.created_at).slice(0, 19).replace("T", " "),
      bands: (bandsByScale.get(Number(s.id)) ?? []).map((b) => mapBand(b as Row)),
    }));

    /* ---- detail: scale ---- */
    if (scaleId) {
      const s = scaleList.find((x) => x.id === scaleId && (archived || x.isActive));
      if (!s) return NextResponse.json({ error: "That scale no longer exists." }, { status: 404 });
      return NextResponse.json({
        scale: s,
        userRole: user.role,
      });
    }

    /* ---- detail: test assignment + student grades ---- */
    if (testId) {
      const tRows = (await q("SELECT * FROM tests WHERE id = ?", [testId])) as Rows;
      const t = tRows[0];
      if (!t) return NextResponse.json({ error: "That test no longer exists." }, { status: 404 });
      if (user.role !== "admin" && Number(t.created_by_id) !== Number(user.id)) return NextResponse.json({ error: "This test is assigned to another teacher." }, { status: 403 });
      const assignRows = (await q("SELECT * FROM test_grade_scales WHERE test_id = ?", [testId])) as Rows;
      const assign = assignRows[0];
      const assignedScale = assign ? scaleList.find((s) => s.id === Number(assign.scale_id)) ?? null : null;
      const [gradeRows, marks] = await Promise.all([q(
        "SELECT * FROM test_student_grades WHERE test_id = ? ORDER BY student_name",
        [testId],
      ), q(markSql + " WHERE m.test_id = ?", [testId])]);
      const grades = new Map(gradeRows.map((row) => [Number(row.student_id), mapGrade(row)]));
      for (const mark of marks) {
        const id = Number(mark.student_id);
        if (mark.obtained === null || specialStatuses.includes(String(mark.entry_status))) {
          grades.set(id, liveGrade(mark, Number(t.max_marks), [], undefined));
        } else {
          grades.set(id, liveGrade(mark, Number(t.max_marks), Number(assign?.approved) === 1 ? assignedScale?.bands ?? [] : [], grades.get(id)));
        }
      }
      return NextResponse.json({
        test: {
          id: Number(t.id),
          testNo: String(t.test_no),
          name: String(t.name),
          className: String(t.class_name || ""),
          subjectName: String(t.subject_name || ""),
          maxMarks: Number(t.max_marks) || 0,
          passMarks: Number(t.pass_marks) || 0,
          status: String(t.status),
          isArchived: Number(t.is_archived) === 1,
          gradingScale: String(t.grading_scale || ""),
        },
        assignment: assign
          ? {
              scaleId: Number(assign.scale_id),
              approved: Number(assign.approved) === 1,
              approvedBy: String(assign.approved_by || ""),
              approvedAt: assign.approved_at ? fmtDateTime(assign.approved_at) : "",
              assignedBy: String(assign.assigned_by || ""),
              assignedAt: fmtDateTime(assign.assigned_at),
            }
          : null,
        assignedScale,
        studentGrades: [...grades.values()].sort((a, b) => a.studentName.localeCompare(b.studentName)),
        scales: scaleList.filter((scale) => archived || scale.isActive),
        userRole: user.role,
      });
    }

    /* ---- list: all assignments ---- */
    const assignRows = (await q(
      `SELECT tgs.*, t.name AS test_name, t.test_no, t.status AS test_status, t.max_marks,
              gs.name AS scale_name, gs.version AS scale_version
         FROM test_grade_scales tgs
         JOIN tests t ON t.id = tgs.test_id
         JOIN grading_scales gs ON gs.id = tgs.scale_id
        ${user.role === "admin" ? "" : "WHERE t.created_by_id = ?"}
        ORDER BY tgs.assigned_at DESC`,
      user.role === "admin" ? [] : [user.id],
    )) as Rows;

    return NextResponse.json({
      tests: (tests as Rows).map((t) => ({
        id: Number(t.id),
        testNo: String(t.test_no),
        name: String(t.name),
        className: String(t.class_name || ""),
        subjectName: String(t.subject_name || ""),
        maxMarks: Number(t.max_marks) || 0,
        status: String(t.status),
        isArchived: Number(t.is_archived) === 1,
      })),
      scales: scaleList.filter((scale) => archived || scale.isActive),
      assignments: assignRows.map((a) => ({
        testId: Number(a.test_id),
        testNo: String(a.test_no),
        testName: String(a.test_name),
        testStatus: String(a.test_status),
        maxMarks: Number(a.max_marks) || 0,
        scaleId: Number(a.scale_id),
        scaleName: String(a.scale_name),
        scaleVersion: String(a.scale_version),
        approved: Number(a.approved) === 1,
        approvedBy: String(a.approved_by || ""),
        approvedAt: a.approved_at ? fmtDateTime(a.approved_at) : "",
        assignedBy: String(a.assigned_by || ""),
        assignedAt: fmtDateTime(a.assigned_at),
      })),
      userRole: user.role,
    });
  } catch (err) {
    console.error("assign-grades particular GET failed", err);
    return NextResponse.json({ error: "Grades could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    if (kind !== "preview" && user.role !== "admin") return NextResponse.json({ error: "Administrator access is required for grading changes." }, { status: 403 });
    const actor = user.name || user.email || "office";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ============ save-scale ============ */
    if (kind === "save-scale") {
      const name = text(body.name, 120).trim();
      const version = text(body.version, 40).trim() || "v1";
      const description = text(body.description, 255).trim();
      const scaleId = Number(body.scaleId) || 0;
      const bands = body.bands;

      if (!name) return bad("Scale name is required.");
      if (!Array.isArray(bands) || !bands.length || bands.length > 100) return bad("Enter between 1 and 100 grade bands.");

      /* validate bands */
      const cleaned: { grade: string; minPct: number; maxPct: number; label: string; isPass: boolean }[] = [];
      const grades = new Set<string>();
      for (const b of bands) {
        if (!b || typeof b !== "object") return bad("Enter a valid grade band.");
        const grade = text(b.grade, 12).trim();
        const minPct = Number(b.minPct);
        const maxPct = Number(b.maxPct);
        const label = text(b.label, 60).trim();
        const isPass = b.isPass === true;
        if (!grade) return bad("Every band needs a grade label.");
        if (grades.has(grade.toLowerCase())) return bad(`Duplicate grade "${grade}" in the scale.`);
        grades.add(grade.toLowerCase());
        if ([b.minPct, b.maxPct].some((value) => !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(value))) ||
            !Number.isFinite(minPct) || !Number.isFinite(maxPct)) return bad("Use percentages with up to two decimal places.");
        if (minPct < 0 || maxPct > 100) return bad("Percentages must be between 0 and 100.");
        if (minPct > maxPct) return bad(`Band ${grade}: min cannot exceed max.`);
        cleaned.push({ grade, minPct, maxPct, label, isPass });
      }
      cleaned.sort((a, b) => a.minPct - b.minPct);
      /* full coverage 0..100, no gaps, no overlaps */
      const coverageError = bandCoverage(cleaned);
      if (coverageError) return bad(coverageError);

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        let targetScaleId = scaleId;
        if (scaleId) {
          const [ex] = (await connection.query("SELECT id FROM grading_scales WHERE id = ? FOR UPDATE", [scaleId])) as unknown as [Rows];
          if (!ex[0]) {
            await connection.rollback();
            return bad("That scale no longer exists.");
          }
          const [approved] = await connection.query("SELECT id FROM test_grade_scales WHERE scale_id = ? AND approved = 1 LIMIT 1", [scaleId]);
          const [combined] = await connection.query(
            `SELECT r.id FROM combined_result_scheme_rules r JOIN combined_result_schemes s ON s.id = r.scheme_id
              WHERE r.combined_scale_id = ? AND (s.approved_at IS NOT NULL OR s.status IN ('Approved','Published')) LIMIT 1`, [scaleId],
          );
          const [approvedExams] = await connection.query("SELECT id FROM exam_grade_scales WHERE scale_id = ? AND approved = 1 LIMIT 1", [scaleId]);
          const [approvedFinals] = await connection.query(
            `SELECT r.id FROM exam_final_scheme_rules r JOIN exam_final_schemes s ON s.id = r.scheme_id
              WHERE r.combined_scale_id = ? AND s.status IN ('Approved','Published') LIMIT 1`, [scaleId],
          );
          if ((approved as Rows).length || (combined as Rows).length || (approvedExams as Rows).length || (approvedFinals as Rows).length) {
            await connection.rollback();
            return conflict("Create a new version to change an approved scale.");
          }
          await connection.query(
            "UPDATE grading_scales SET name = ?, version = ?, description = ?, updated_at = NOW() WHERE id = ?",
            [name, version, description, scaleId],
          );
          await connection.query("DELETE FROM grading_scale_bands WHERE scale_id = ?", [scaleId]);
        } else {
          const [ins] = (await connection.query(
            "INSERT INTO grading_scales (name, version, description, created_by, created_by_id) VALUES (?, ?, ?, ?, ?)",
            [name, version, description, actor, user.id],
          )) as unknown as [{ insertId: number }];
          targetScaleId = Number(ins.insertId);
        }

        for (let i = 0; i < cleaned.length; i++) {
          const b = cleaned[i];
          await connection.query(
            "INSERT INTO grading_scale_bands (scale_id, grade, min_pct, max_pct, label, is_pass, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [targetScaleId, b.grade, b.minPct, b.maxPct, b.label, b.isPass ? 1 : 0, i],
          );
        }
        await connection.commit();
        return NextResponse.json({
          message: `Grading scale "${name}" (${version}) saved with ${cleaned.length} band(s).`,
          scaleId: targetScaleId,
        });
      } catch (err) {
        await connection.rollback();
        if ((err as { code?: string }).code === "ER_DUP_ENTRY") return conflict("A scale with this name and version already exists.");
        throw err;
      } finally {
        connection.release();
      }
    }

    /* ============ archive-scale ============ */
    if (kind === "archive-scale") {
      const scaleId = Number(body.scaleId) || 0;
      if (!scaleId) return bad("No scale selected.");
      await q("UPDATE grading_scales SET is_active = 0, updated_at = NOW() WHERE id = ?", [scaleId]);
      return NextResponse.json({ message: "Grading scale archived." });
    }


    if (["assign-scale", "approve-scale", "override-grade"].includes(kind)) {
      const testId = Number(body.testId);
      if (!Number.isSafeInteger(testId) || testId < 1) return bad("Select a test.");
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [tests] = await connection.query("SELECT status, is_archived, max_marks FROM tests WHERE id = ? FOR UPDATE", [testId]);
        const test = (tests as Rows)[0];
        if (!test) return bad("That test no longer exists.");
        if (frozenTestGrades(test.status, test.is_archived)) return conflict("Grading is read-only for published, locked or archived tests.");
        const [assignments] = await connection.query("SELECT scale_id, approved FROM test_grade_scales WHERE test_id = ?", [testId]);
        const assignment = (assignments as Rows)[0];

        let message = "";
        if (kind === "assign-scale") {
          if (Number(assignment?.approved) === 1) return conflict("The approved scale is frozen for this test.");
          const scaleId = Number(body.scaleId);
          if (!Number.isSafeInteger(scaleId) || scaleId < 1) return bad("Select a scale.");
          const [scales] = await connection.query("SELECT id FROM grading_scales WHERE id = ? AND is_active = 1 FOR UPDATE", [scaleId]);
          if (!(scales as Rows).length) return bad("Choose an active grading scale.");
          await connection.query(
            `INSERT INTO test_grade_scales (test_id, scale_id, assigned_by) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE scale_id = VALUES(scale_id), assigned_by = VALUES(assigned_by), assigned_at = NOW()`,
            [testId, scaleId, actor],
          );
          message = "Scale assigned. Approval is pending.";
        } else if (kind === "approve-scale") {
          if (!assignment) return bad("Assign a grading scale first.");
          if (Number(assignment.approved) === 1) return conflict("The scale is already approved.");
          const [scales] = await connection.query("SELECT id FROM grading_scales WHERE id = ? AND is_active = 1 FOR UPDATE", [assignment.scale_id]);
          if (!(scales as Rows).length) return conflict("Assign an active grading scale before approving.");
          const [bandRows] = await connection.query("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct", [assignment.scale_id]);
          const coverageError = bandCoverage((bandRows as Rows).map(mapBand), true);
          if (coverageError) return bad(coverageError);
          await connection.query("UPDATE test_grade_scales SET approved = 1, approved_by = ?, approved_at = NOW() WHERE test_id = ?", [actor, testId]);
          message = "Scale approved and frozen for this test.";
        } else {
          if (Number(assignment?.approved) !== 1) return bad("Approve the test's grading scale first.");
          const studentId = Number(body.studentId);
          const finalGrade = text(body.finalGrade, 12).trim();
          const reason = text(body.reason, 255).trim();
          if (!Number.isSafeInteger(studentId) || studentId < 1 || !finalGrade || !reason) return bad("Choose a student and final grade, and enter a reason.");
          const [bandRows] = await connection.query("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order, min_pct", [assignment.scale_id]);
          const bands = (bandRows as Rows).map(mapBand);
          if (!bands.some((band) => band.grade === finalGrade)) return bad("Choose a grade from the approved scale.");
          const [markRows] = await connection.query(markSql + " WHERE m.test_id = ? AND m.student_id = ? FOR UPDATE", [testId, studentId]);
          const mark = (markRows as Rows)[0];
          const [savedRows] = await connection.query("SELECT * FROM test_student_grades WHERE test_id = ? AND student_id = ? FOR UPDATE", [testId, studentId]);
          const saved = (savedRows as Rows)[0];
          const grade = mark ? liveGrade(mark, Number(test.max_marks), bands, saved && mapGrade(saved)) : saved && mapGrade(saved);
          if (!grade?.calculatedGrade || grade.marks === null) return bad("Enter marks for this student before overriding their grade.");
          await connection.query(
            `INSERT INTO test_student_grades (test_id, student_id, admission_no, student_name, marks, max_marks, percentage,
                      calculated_grade, final_grade, is_override, override_reason, override_by, override_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE final_grade = VALUES(final_grade), is_override = 1, override_reason = VALUES(override_reason),
               override_by = VALUES(override_by), override_at = NOW(), updated_at = NOW()`,
            [testId, studentId, grade.admissionNo, grade.studentName, grade.marks, grade.maxMarks, grade.percentage,
              grade.calculatedGrade, finalGrade, reason, actor],
          );
          await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, 'Grade override', ?, ?)",
            [testId, actor, (grade.admissionNo + " · " + (grade.finalGrade || grade.calculatedGrade) + " → " + finalGrade + " · " + reason).slice(0, 255)]);
          message = "Final grade updated. The calculated percentage remains " + grade.percentage + "%.";
        }
        await connection.commit();
        return NextResponse.json({ message });
      } finally {
        await connection.rollback().catch(() => undefined);
        connection.release();
      }
    }

    /* ============ preview (sample marks) ============ */
    if (kind === "preview") {
      const scaleId = Number(body.scaleId) || 0;
      const maxMarks = Number(body.maxMarks);
      const marks = body.marks;
      if (!scaleId) return bad("Scale is required for preview.");
      if (!Number.isFinite(maxMarks) || maxMarks <= 0) return bad("Max marks must be greater than 0.");
      if (!Array.isArray(marks) || !marks.length || marks.length > 100) return bad("Enter between 1 and 100 sample marks.");
      const bandRows = (await q("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order, min_pct", [scaleId])) as Rows;
      const bands = bandRows.map(mapBand);
      if (!bands.length) return bad("Choose a scale with grade bands.");
      const results = marks.map((m) => {
        const mk = Number(m);
        if ((typeof m !== "string" && typeof m !== "number") || !String(m).trim() || !Number.isFinite(mk) || mk < 0) return { marks: String(m ?? ""), percentage: null, grade: "Invalid", pass: false };
        if (mk > maxMarks) return { marks: mk, percentage: null, grade: "Exceeds max", pass: false };
        const pct = markPercentage(mk, maxMarks);
        const band = bands.find((b) => pct >= b.minPct && pct <= b.maxPct);
        return {
          marks: mk,
          percentage: pct,
          grade: band ? band.grade : "—",
          label: band ? band.label : "",
          pass: band ? band.isPass : false,
        };
      });
      return NextResponse.json({ results, bands });
    }

    /* ============ save-student-grades ============ */
    if (kind === "save-student-grades") {
      const testId = Number(body.testId) || 0;
      const grades = (body.grades as { studentId: number; admissionNo?: string; studentName?: string; marks: number | null; maxMarks: number }[] | undefined) ?? [];
      if (!testId) return bad("No test selected.");
      const assignRows = (await q("SELECT scale_id FROM test_grade_scales WHERE test_id = ? AND approved = 1", [testId])) as Rows;
      const assign = assignRows[0];
      if (!assign) return bad("Approve a grading scale for this test first.");
      const scaleId = Number(assign.scale_id);
      const bandRows = (await q("SELECT * FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order, min_pct", [scaleId])) as Rows;
      const bands = bandRows.map(mapBand);
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [tests] = await connection.query("SELECT max_marks, status, is_archived FROM tests WHERE id = ? FOR UPDATE", [testId]);
        const test = (tests as Rows)[0];
        if (!test || frozenTestGrades(test.status, test.is_archived)) {
          await connection.rollback();
          return conflict("Choose a test that is open for grading changes.");
        }
        const testMax = Number(test.max_marks);
        for (const g of grades) {
          const marks = g.marks;
          const maxM = g.maxMarks || testMax;
          let percentage = 0;
          let calculated = "";
          if (marks !== null && marks !== undefined && Number.isFinite(Number(marks))) {
            percentage = maxM > 0 ? markPercentage(Number(marks), maxM) : 0;
            const band = bands.find((b) => percentage >= b.minPct && percentage <= b.maxPct);
            calculated = band ? band.grade : "";
          }
          await connection.query(
            `INSERT INTO test_student_grades
               (test_id, student_id, admission_no, student_name, marks, max_marks, percentage, calculated_grade, final_grade)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               marks = VALUES(marks), max_marks = VALUES(max_marks), percentage = VALUES(percentage),
               calculated_grade = VALUES(calculated_grade),
               final_grade = IF(is_override = 1, final_grade, VALUES(calculated_grade)),
               updated_at = NOW()`,
            [testId, g.studentId, g.admissionNo || "", g.studentName || "", marks, maxM, Math.round(percentage * 100) / 100, calculated, calculated],
          );
        }
        await connection.commit();
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
      return NextResponse.json({ message: `${grades.length} student grade(s) saved.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("assign-grades particular POST failed", err);
    return NextResponse.json({ error: "The grade assignment could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function conflict(error: string) {
  return NextResponse.json({ error }, { status: 409 });
}

function liveGrade(mark: Row, maxMarks: number, bands: ReturnType<typeof mapBand>[], saved?: ReturnType<typeof mapGrade>) {
  const entryStatus = String(mark.entry_status || "");
  const marks = mark.obtained === null || specialStatuses.includes(entryStatus) ? null : Number(mark.obtained);
  const percentage = marks !== null && maxMarks > 0 ? markPercentage(marks, maxMarks) : null;
  const calculatedGrade = percentage === null ? "" : bands.find((band) => percentage >= band.minPct && percentage <= band.maxPct)?.grade || "";
  const useOverride = Boolean(calculatedGrade && saved?.isOverride);
  return {
    id: Number(mark.student_id), studentId: Number(mark.student_id), admissionNo: String(mark.admission_no || saved?.admissionNo || ""),
    studentName: String(mark.full_name || saved?.studentName || ""), marks, maxMarks, percentage, calculatedGrade, entryStatus,
    finalGrade: useOverride ? saved!.finalGrade : calculatedGrade, isOverride: useOverride,
    overrideReason: useOverride ? saved!.overrideReason : "", overrideBy: useOverride ? saved!.overrideBy : "", overrideAt: useOverride ? saved!.overrideAt : "",
  };
}

function fmtDate(v: unknown): string {
  if (!v) return "";
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

function fmtDateTime(v: unknown): string {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(String(v).replace(" ", "T"));
  if (isNaN(d.getTime())) return String(v).replace("T", " ").slice(0, 19);
  const date = fmtDate(d);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  return `${date} ${h}:${m}:${s}`;
}

function mapBand(b: Record<string, unknown>) {
  return {
    id: Number(b.id),
    grade: String(b.grade),
    minPct: Number(b.min_pct) || 0,
    maxPct: Number(b.max_pct) || 0,
    label: String(b.label || ""),
    isPass: Number(b.is_pass) === 1,
    sortOrder: Number(b.sort_order) || 0,
  };
}

function mapGrade(g: Record<string, unknown>) {
  return {
    id: Number(g.id),
    studentId: Number(g.student_id),
    admissionNo: String(g.admission_no || ""),
    studentName: String(g.student_name || ""),
    marks: g.marks === null ? null : Number(g.marks),
    maxMarks: Number(g.max_marks) || 0,
    percentage: g.marks === null ? null : Number(g.percentage) || 0,
    entryStatus: "",
    calculatedGrade: String(g.calculated_grade || ""),
    finalGrade: String(g.final_grade || ""),
    isOverride: Number(g.is_override) === 1,
    overrideReason: String(g.override_reason || ""),
    overrideBy: String(g.override_by || ""),
    overrideAt: g.override_at ? fmtDateTime(g.override_at) : "",
  };
}
