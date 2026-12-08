import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { specialMarkStatuses, validMark } from "@/lib/test-marks-entry";

/**
 * Test Management > Marks Entry (PRD).
 *
 *   "Test/class/subject select > assigned teacher roster load >
 *    obtained marks ya special status enter/import > validate totals >
 *    Save Draft > Submit for Review. Reviewer return corrections ya
 *    approve kare. Marks lock approval/publication ke baad; changes
 *    reason aur republish audit se."
 *
 * Contract:
 *  - Roster: active students of the test's class/sections (teacher
 *    only sees own-created tests; admin sees all).
 *  - Marks rules: 0 <= obtained <= max_marks; Blank = Not Entered (no
 *    row); zero = actual zero; Absent / Exempt / Withheld are separate
 *    entry statuses, mutually exclusive with an obtained value.
 *  - Save Draft works while the review round is Draft or Returned.
 *  - Submit for Review -> reviewer (admin) approves or returns with a
 *    note. Approve locks the marks.
 *  - After lock (Approved submission or Approved/Published/Locked
 *    test), any correction requires a reason (>= 10 chars) and is
 *    written to the audit trail ("Marks changed after lock"); the
 *    submission stays approved but every change is re-audited before
 *    the next publication.
 */

type Rows = Record<string, unknown>[];

const EDITABLE_TEST_STATUS = ["Marks Open", "Under Review"];
const LOCKED_TEST_STATUS = ["Approved", "Published", "Locked"];
const sectionsOf = (test: Record<string, unknown>) => String(test.section_names || "").split(",").map((s) => s.trim()).filter(Boolean);
const rosterClause = "status = 'Active' AND grade = ? AND section IN (?) AND (? = '' OR campus = ?)";
const rosterParams = (test: Record<string, unknown>) => [String(test.class_name), sectionsOf(test), String(test.campus || ""), String(test.campus || "")];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const testId = Number(url.searchParams.get("testId")) || 0;
    /* admin sees all tests; teacher (staff) only their own assigned ones */
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= detail: roster + marks + review state ================= */
    if (testId) {
      const testRows = await q("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId]);
      const t = testRows[0];
      if (!t) return NextResponse.json({ error: "That test no longer exists." }, { status: 404 });
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This test is assigned to another teacher." }, { status: 403 });
      }

      const roster = sectionsOf(t).length ? await q(
        `SELECT id, admission_no, full_name, roll_number, section
           FROM students
          WHERE ${rosterClause}
          ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
        rosterParams(t),
      ) : [];

      const marks = (await q("SELECT * FROM test_marks WHERE test_id = ?", [testId])) as Rows;
      const marksMap = new Map<number, { obtained: number | null; entryStatus: string | null }>();
      for (const m of marks) {
        marksMap.set(Number(m.student_id), {
          obtained: m.obtained === null || m.obtained === undefined ? null : Number(m.obtained),
          entryStatus: m.entry_status ? String(m.entry_status) : null,
        });
      }
      const sub = (await q("SELECT * FROM marks_submissions WHERE test_id = ?", [testId])) as Rows;
      const scales = await q("SELECT 1 FROM test_grade_scales WHERE test_id = ? AND approved = 1", [testId]);
      const s = sub[0];
      const events = (await q(
        "SELECT event, actor, note, created_at FROM test_events WHERE test_id = ? ORDER BY id DESC LIMIT 50",
        [testId],
      )) as Rows;

      const students = (roster as { id: number | string; admission_no: string; full_name: string; roll_number: string; section: string }[]).map((r) => {
        const m = marksMap.get(Number(r.id));
        return {
          studentId: Number(r.id),
          admissionNo: String(r.admission_no || ""),
          fullName: String(r.full_name || ""),
          rollNumber: String(r.roll_number || ""),
          section: String(r.section || ""),
          obtained: m?.obtained ?? null,
          entryStatus: m?.entryStatus ?? null,
        };
      });

      return NextResponse.json({
        test: mapTest(t),
        scaleApproved: scales.length > 0,
        submission: s
          ? {
              status: String(s.status),
              submittedBy: String(s.submitted_by || ""),
              submittedByById: s.submitted_by_id ? Number(s.submitted_by_id) : null,
              submittedAt: s.submitted_at ? fmtDateTime(s.submitted_at) : "",
              reviewedBy: String(s.reviewed_by || ""),
              reviewedAt: s.reviewed_at ? fmtDateTime(s.reviewed_at) : "",
              reviewNote: String(s.review_note || ""),
            }
          : null,
        students,
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: fmtDateTime(e.created_at) })),
        userRole: user.role,
      });
    }

    /* ================= list: entry queue ================= */
    const tests = (await q(
      `SELECT t.*, COALESCE(ms.status, 'NotSubmitted') AS submission_status,
              (SELECT COUNT(*) FROM test_marks tm WHERE tm.test_id = t.id) AS marked_count
         FROM tests t
         LEFT JOIN marks_submissions ms ON ms.test_id = t.id
        WHERE t.is_archived = 0${mineSql}
          AND t.status IN ('Marks Open','Under Review','Approved','Published','Locked')
        ORDER BY t.assessment_date DESC, t.id DESC
        LIMIT 200`,
      mineParams,
    )) as Rows;
    const mapped = tests.map((row) => ({ ...mapTest(row), submissionStatus: String(row.submission_status), markedCount: Number(row.marked_count) || 0 }));

    return NextResponse.json({
      tests: mapped,
      summary: {
        toEnter: mapped.filter((t) => EDITABLE_TEST_STATUS.includes(t.status) && !["Submitted", "Approved"].includes(t.submissionStatus)).length,
        pendingReview: mapped.filter((t) => t.submissionStatus === "Submitted").length,
        approved: mapped.filter((t) => t.submissionStatus === "Approved").length,
        locked: mapped.filter((t) => LOCKED_TEST_STATUS.includes(t.status) || t.submissionStatus === "Approved").length,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("marks-entry GET failed", err);
    return NextResponse.json({ error: "Tests could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return bad("Enter a valid marks request.");
    const kind = text(body.kind, 40);
    const testId = Number(body.testId);
    if (!Number.isSafeInteger(testId) || testId < 1) return bad("Select a test.");
    const isAdmin = user.role === "admin";
    const reviewing = ["approve-marks", "return-marks"].includes(kind);
    const submitting = kind === "submit-for-review";
    if (!reviewing && !submitting && kind !== "save-marks") return bad("Unknown marks action.");
    if (reviewing && !isAdmin) return NextResponse.json({ error: "Only an administrator can review marks." }, { status: 403 });

    const actor = user.name || user.email || "office";
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const query = (sql: string, params: unknown[] = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
      const [test] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0 FOR UPDATE", [testId]);
      if (!test) return NextResponse.json({ error: "That test is unavailable." }, { status: 404 });
      if (!isAdmin && Number(test.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This test is assigned to another teacher." }, { status: 403 });
      }
      const [submission] = await query("SELECT * FROM marks_submissions WHERE test_id = ? FOR UPDATE", [testId]);
      const submissionStatus = String(submission?.status || "NotSubmitted");
      const testStatus = String(test.status);
      const locked = LOCKED_TEST_STATUS.includes(testStatus) || submissionStatus === "Approved";
      const note = text(body.note, 255).trim();
      let event = "";
      let auditNote = "";
      let message = "";

      if (reviewing) {
        if (submissionStatus !== "Submitted") return conflict("Only submitted marks can be reviewed.");
        if (kind === "return-marks" && note.length < 5) return bad("Enter a correction note of at least 5 characters.");
        const approved = kind === "approve-marks";
        await connection.query("UPDATE marks_submissions SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE test_id = ?",
          [approved ? "Approved" : "Returned", actor, note, testId]);
        event = approved ? "Marks approved (locked)" : "Marks returned for corrections";
        auditNote = note;
        message = approved ? "Marks approved and locked." : "Marks returned with your correction note.";
      } else {
        if (!EDITABLE_TEST_STATUS.includes(testStatus) && !locked) return conflict("Marks entry is not open for this test.");
        if (submissionStatus === "Submitted") return conflict("Return the submission before changing marks under review.");
        if (submitting && locked) return conflict("These marks are already locked.");
        if (!locked) {
          const scale = await query("SELECT 1 FROM test_grade_scales WHERE test_id = ? AND approved = 1", [testId]);
          if (!scale.length) return conflict("Approve a grading scale for this test before entering or submitting marks.");
        }
        const reason = text(body.reason, 255).trim();
        if (locked && reason.length < 10) return bad("Enter a correction reason of at least 10 characters.");
        if (body.rows !== undefined && !Array.isArray(body.rows)) return bad("Enter valid roster rows.");
        const input = Array.isArray(body.rows) ? body.rows : [];
        const maxMarks = Number(test.max_marks);
        const roster = sectionsOf(test).length ? await query("SELECT id FROM students WHERE " + rosterClause, rosterParams(test)) : [];
        const ids = new Set(roster.map((row) => Number(row.id)));
        const seen = new Set<number>();
        const rows: { id: number; marks: number | null; status: string; clear: boolean }[] = [];
        for (const row of input) {
          if (!row || typeof row !== "object") return bad("Enter a valid roster row.");
          const id = Number(row.studentId);
          if (!ids.has(id)) return bad("One or more students are outside the test roster.");
          if (seen.has(id)) return bad("Each student can only be submitted once.");
          seen.add(id);
          const status = text(row.markStatus, 20).trim();
          const raw = row.obtained;
          const marks = raw === null || raw === undefined || raw === "" ? null : Number(raw);
          if (status && !(specialMarkStatuses as readonly string[]).includes(status)) return bad("Choose Absent, Exempt or Withheld for a special status.");
          if (marks !== null && (status || row.clear === true)) return bad("Choose marks or a special status for each student.");
          if (marks !== null && (typeof raw !== "number" && typeof raw !== "string" || !validMark(String(raw), maxMarks))) {
            return bad("Marks must be between 0 and " + maxMarks + " with up to two decimal places.");
          }
          if (status && row.clear === true) return bad("Choose a status or clear the entry.");
          if (marks !== null || status || row.clear === true) rows.push({ id, marks, status, clear: row.clear === true });
        }
        if (!submitting && !rows.length) return bad("There are no marks or status changes to save.");
        for (const row of rows) {
          if (row.clear) {
            await connection.query("DELETE FROM test_marks WHERE test_id = ? AND student_id = ?", [testId, row.id]);
            await connection.query(`UPDATE test_student_grades SET marks = NULL, percentage = 0, calculated_grade = '', final_grade = '',
              is_override = 0, override_reason = '', override_by = '', override_at = NULL, updated_at = NOW()
              WHERE test_id = ? AND student_id = ?`, [testId, row.id]);
          } else {
            await connection.query(
              `INSERT INTO test_marks (test_id, student_id, obtained, entry_status, entered_by, entered_by_id, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, NOW())
               ON DUPLICATE KEY UPDATE obtained = VALUES(obtained), entry_status = VALUES(entry_status),
                 entered_by = VALUES(entered_by), entered_by_id = VALUES(entered_by_id), updated_at = NOW()`,
              [testId, row.id, row.marks, row.status || null, actor, user.id],
            );
          }
        }
        if (submitting) {
          const marked = ids.size ? await query("SELECT student_id FROM test_marks WHERE test_id = ? AND student_id IN (?) AND (obtained IS NOT NULL OR entry_status IN ('Absent','Exempt','Withheld'))", [testId, [...ids]]) : [];
          if (!marked.length) return bad("Enter marks or a special status for at least one student before submitting.");
          const blanks = ids.size - marked.length;
          await connection.query(
            `INSERT INTO marks_submissions (test_id, status, submitted_by, submitted_by_id, submitted_at) VALUES (?, 'Submitted', ?, ?, NOW())
             ON DUPLICATE KEY UPDATE status = 'Submitted', submitted_by = VALUES(submitted_by), submitted_by_id = VALUES(submitted_by_id),
               submitted_at = NOW(), reviewed_by = '', reviewed_at = NULL, review_note = ''`, [testId, actor, user.id],
          );
          event = "Marks submitted for review";
          auditNote = marked.length + " recorded · " + blanks + " not entered";
          message = "Marks submitted for review. " + auditNote + ".";
        } else if (locked) {
          event = "Marks changed after lock";
          auditNote = (rows.length + " row(s) · " + reason).slice(0, 255);
          message = "Correction saved and recorded in the audit trail.";
        } else {
          await connection.query(
            "INSERT INTO marks_submissions (test_id, status) VALUES (?, 'Draft') ON DUPLICATE KEY UPDATE status = 'Draft', reviewed_by = '', reviewed_at = NULL, review_note = ''",
            [testId],
          );
          message = "Draft saved for " + rows.length + " student(s).";
        }
      }
      if (event) {
        await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)", [testId, event, actor, auditNote]);
      }
      await connection.commit();
      return NextResponse.json({ message });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    console.error("marks-entry POST failed", err);
    return NextResponse.json({ error: "The marks could not be saved." }, { status: 500 });
  }
}

function conflict(error: string) {
  return NextResponse.json({ error }, { status: 409 });
}


function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function mapTest(t: Record<string, unknown>) {
  return {
    id: Number(t.id),
    testNo: String(t.test_no || ""),
    name: String(t.name || ""),
    academicYearName: String(t.academic_year_name || ""),
    term: String(t.term || ""),
    campus: String(t.campus || ""),
    classId: t.class_id ? Number(t.class_id) : null,
    className: String(t.class_name || ""),
    sectionNames: String(t.section_names || ""),
    subjectName: String(t.subject_name || ""),
    maxMarks: Number(t.max_marks) || 0,
    passMarks: Number(t.pass_marks) || 0,
    assessmentDate: fmtDate(t.assessment_date),
    status: String(t.status || ""),
    createdBy: String(t.created_by || ""),
  };
}

/* mysql2 pool returns Date objects; format calendar dates in local time (ISO would shift the day). */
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
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
