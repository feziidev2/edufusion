import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Test Management > Teacher Remarks (For Particular Test) (PRD).
 *
 *   "Test/student select > subject/class remarks, strengths aur
 *    improvement notes enter > Save Draft > reviewer approve.
 *    Parent-visible remarks publication ke baad show. Multiple
 *    teachers ke remarks subject-wise retain hon."
 *
 * Contract:
 *  - One remark row PER TEACHER per (test, student): every teacher's
 *    remarks are retained side by side (uq test+student+teacher).
 *  - Status flow per remark: Draft -> Submitted -> Approved (admin).
 *  - Only the author edits their own remark, and only while it is a
 *    Draft (approved remarks are locked).
 *  - Parent visibility flag turns on only when the test is Published
 *    or Locked; approved remarks stay internal until then.
 *  - Audit narration via the existing test_events trail.
 */

type Rows = Record<string, unknown>[];
const REMARK_TEST_STATUS = ["Marks Open", "Under Review", "Approved", "Published", "Locked"];
const PARENT_VISIBLE_STATUS = ["Published", "Locked"];
const rosterSql = "s.status = 'Active' AND s.grade = ? AND s.section IN (?) AND (? = '' OR s.campus = ?)";
const sectionsOf = (test: Record<string, unknown>) => String(test.section_names || "").split(",").map((value) => value.trim()).filter(Boolean);
const rosterParams = (test: Record<string, unknown>) => [String(test.class_name), sectionsOf(test), String(test.campus || ""), String(test.campus || "")];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const testId = Number(url.searchParams.get("testId")) || 0;
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= detail ================= */
    if (testId) {
      const testRows = await q("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId]);
      const t = testRows[0];
      if (!t) return NextResponse.json({ error: "That test no longer exists." }, { status: 404 });
      if (!REMARK_TEST_STATUS.includes(String(t.status))) return bad("Remarks open when the test reaches Marks Open.");
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This test is assigned to another teacher." }, { status: 403 });
      }
      const roster = sectionsOf(t).length ? await q(
        `SELECT id, admission_no, full_name, roll_number, section
           FROM students s
          WHERE ${rosterSql}
          ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
        rosterParams(t),
      ) : [];

      const remarks = await q(`SELECT r.*, s.full_name, s.admission_no FROM test_remarks r
        LEFT JOIN students s ON s.id = r.student_id WHERE r.test_id = ? ORDER BY r.id`, [testId]);
      /* group per student: my remark + peer-approved remarks (retained) */
      const remarksByStudent = new Map<number, Record<string, unknown>[]>;
      for (const r of remarks) {
        const sid = Number(r.student_id);
        if (!remarksByStudent.has(sid)) remarksByStudent.set(sid, []);
        remarksByStudent.get(sid)!.push(r);
      }

      const students = (roster as { id: number | string; admission_no: string; full_name: string; roll_number: string; section: string }[]).map((r) => {
        const sid = Number(r.id);
        const group = remarksByStudent.get(sid) ?? [];
        const mine = group.find((g) => Number(g.entered_by_id) === Number(user.id)) ?? null;
        const peers = group.filter((g) => Number(g.entered_by_id) !== Number(user.id) && String(g.status) === "Approved");
        return {
          studentId: sid,
          admissionNo: String(r.admission_no || ""),
          fullName: String(r.full_name || ""),
          rollNumber: String(r.roll_number || ""),
          section: String(r.section || ""),
          mine: mine ? mapRemark(mine) : null,
          peers: peers.map(mapRemark),
        };
      });

      const events = (await q(
        "SELECT event, actor, note, created_at FROM test_events WHERE test_id = ? AND event LIKE 'Remark%' ORDER BY id DESC LIMIT 50",
        [testId],
      )) as Rows;

      return NextResponse.json({
        test: mapTest(t),
        parentVisible: PARENT_VISIBLE_STATUS.includes(String(t.status)),
        submitted: isAdmin ? remarks.filter((row) => row.status === "Submitted").map((row) => ({
          ...mapRemark(row), studentName: String(row.full_name || "Student"), admissionNo: String(row.admission_no || ""),
        })) : [],
        students,
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: fmtDateTime(e.created_at) })),
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const tests = (await q(
      `SELECT t.*,
              COALESCE(r.remark_count, 0) AS remark_count, COALESCE(r.pending_count, 0) AS pending_count,
              COALESCE(r.approved_count, 0) AS approved_count
         FROM tests t
         LEFT JOIN (SELECT test_id, COUNT(*) AS remark_count, SUM(status = 'Submitted') AS pending_count,
                           SUM(status = 'Approved') AS approved_count FROM test_remarks GROUP BY test_id) r ON r.test_id = t.id
        WHERE t.is_archived = 0${mineSql}
          AND t.status IN ('Marks Open','Under Review','Approved','Published','Locked')
        ORDER BY t.assessment_date DESC, t.id DESC
        LIMIT 200`,
      mineParams,
    )) as Rows;
    const mapped = (tests as Rows[number][]).map((row) => ({
      ...mapTest(row),
      remarkCount: Number(row.remark_count) || 0,
      pendingCount: Number(row.pending_count) || 0,
      parentVisible: PARENT_VISIBLE_STATUS.includes(String(row.status)) && Number(row.approved_count) > 0,
    }));

    return NextResponse.json({
      tests: mapped,
      summary: {
        toWrite: mapped.filter((t) => t.remarkCount === 0).length,
        pendingReview: mapped.reduce((a, t) => a + t.pendingCount, 0),
        parentVisible: mapped.filter((t) => t.parentVisible).length,
        total: mapped.length,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("teacher-remarks GET failed", err);
    return NextResponse.json({ error: "Tests could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return bad("Enter a valid remarks request.");
    const kind = text(body.kind, 30);
    const review = kind === "approve-remarks" || kind === "return-remark";
    const submit = kind === "submit-remark";
    const isAdmin = user.role === "admin";
    if (!review && !submit && kind !== "save-remark") return bad("Unknown remark action.");
    if (review && !isAdmin) return NextResponse.json({ error: "Only an administrator can review remarks." }, { status: 403 });
    const testId = Number(body.testId);
    if (!Number.isSafeInteger(testId) || testId < 1) return bad("Select a test.");
    const actor = user.name || user.email || "office";

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q = (sql: string, params: unknown[] = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
      const [test] = await q("SELECT * FROM tests WHERE id = ? AND is_archived = 0 FOR UPDATE", [testId]);
      if (!test) return NextResponse.json({ error: "That test is unavailable." }, { status: 404 });
      if (!REMARK_TEST_STATUS.includes(String(test.status))) return bad("Remarks open when the test reaches Marks Open.");
      if (!isAdmin && Number(test.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This test is assigned to another teacher." }, { status: 403 });
      }

      let message: string;
      if (review) {
        const ids = Array.isArray(body.remarkIds) ? body.remarkIds.map(Number) : [];
        if ((body.remarkIds !== undefined && (!Array.isArray(body.remarkIds) || !ids.length)) ||
            ids.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) return bad("Select valid submitted remarks.");
        const reason = text(body.note, 220).trim();
        if (kind === "return-remark" && (ids.length !== 1 || reason.length < 5)) return bad("Choose one remark and enter a correction note of at least 5 characters.");
        const pending = await q(`SELECT id FROM test_remarks WHERE test_id = ? AND status = 'Submitted'${ids.length ? " AND id IN (?)" : ""} FOR UPDATE`,
          ids.length ? [testId, ids] : [testId]);
        if (!pending.length || (ids.length && pending.length !== ids.length)) return conflict("One or more remarks are no longer submitted. Refresh the review queue.");
        const approved = kind === "approve-remarks";
        await connection.query(`UPDATE test_remarks SET status = ?, reviewed_by = ?, reviewed_at = NOW(), updated_at = NOW()
          WHERE test_id = ? AND id IN (?)`, [approved ? "Approved" : "Draft", actor, testId, pending.map((row) => Number(row.id))]);
        for (const row of pending) {
          await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)", [testId,
            approved ? "Remark approved" : "Remark returned for changes", actor, "Remark #" + row.id + (reason ? " · " + reason : "")]);
        }
        message = approved ? pending.length + " remark(s) approved." : "Remark returned to the author's draft.";
      } else {
        const studentId = Number(body.studentId);
        if (!Number.isSafeInteger(studentId) || studentId < 1) return bad("Select a student.");
        const [student] = sectionsOf(test).length ? await q("SELECT s.full_name FROM students s WHERE s.id = ? AND " + rosterSql, [studentId, ...rosterParams(test)]) : [];
        if (!student) return bad("That student is not on this test's roster.");
        const [existing] = await q(`SELECT id, class_remarks, strengths, improvements, status FROM test_remarks
          WHERE test_id = ? AND student_id = ? AND entered_by_id = ? FOR UPDATE`, [testId, studentId, user.id]);
        if (existing && existing.status !== "Draft") return conflict("Only draft remarks can be edited.");
        const provided = ["classRemarks", "strengths", "improvements"].some((key) => Object.hasOwn(body, key));
        const notes = provided
          ? [text(body.classRemarks, 500), text(body.strengths, 500), text(body.improvements, 500)].map((value) => value.trim())
          : [existing?.class_remarks, existing?.strengths, existing?.improvements].map((value) => String(value || ""));
        if (!notes.some(Boolean)) return bad("Write a remark, strength or improvement note.");
        const next = submit ? "Submitted" : "Draft";
        await connection.query(
          `INSERT INTO test_remarks (test_id, student_id, subject_name, class_remarks, strengths, improvements, status, entered_by, entered_by_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE class_remarks = VALUES(class_remarks), strengths = VALUES(strengths), improvements = VALUES(improvements),
               status = VALUES(status), reviewed_by = '', reviewed_at = NULL, updated_at = NOW()`,
          [testId, studentId, String(test.subject_name || ""), ...notes, next, actor, user.id],
        );
        await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [testId, submit ? "Remark submitted for review" : "Remark saved as draft", actor, (String(student.full_name) + " · " + String(test.subject_name || "")).slice(0, 255)]);
        message = submit ? "Remark submitted for review." : "Remark draft saved.";
      }

      await connection.commit();
      return NextResponse.json({ message });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    console.error("teacher-remarks POST failed", err);
    return NextResponse.json({ error: "The remarks could not be saved." }, { status: 500 });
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
    className: String(t.class_name || ""),
    campus: String(t.campus || ""),
    sectionNames: String(t.section_names || ""),
    subjectName: String(t.subject_name || ""),
    maxMarks: Number(t.max_marks) || 0,
    assessmentDate: fmtDate(t.assessment_date),
    status: String(t.status || ""),
  };
}

function mapRemark(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    subjectName: String(r.subject_name || ""),
    classRemarks: String(r.class_remarks || ""),
    strengths: String(r.strengths || ""),
    improvements: String(r.improvements || ""),
    status: String(r.status || ""),
    enteredBy: String(r.entered_by || ""),
    enteredById: r.entered_by_id ? Number(r.entered_by_id) : null,
    reviewedBy: String(r.reviewed_by || ""),
    reviewedAt: r.reviewed_at ? fmtDateTime(r.reviewed_at) : "",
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
