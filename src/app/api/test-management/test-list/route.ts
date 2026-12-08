import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Test Management > Test List (PRD).
 *
 *   "Common assessment rules: har test ka campus/session/class/subject
 *    scope, maximum/pass marks, date, grading scale version aur
 *    publication status ho. Blank marks = Not Entered; zero = actual
 *    zero; Absent, Exempt aur Withheld alag statuses. Marks maximum
 *    se zyada ya negative na hon. Combined result ke weights ka
 *    total 100% ho; missing tests ka treatment explicit ho. Formula:
 *    weighted percentage = sum of each included test percentage
 *    multiplied by its weight. Grading aur rounding policy calculation
 *    se pehle select ho."
 *
 *   "Test List: Teacher/Admin Add Test > name*, session*, term*,
 *    class/sections*, subjects*, max/pass marks*, assessment date aur
 *    weight enter > Save Draft > schedule/publish internally. Status
 *    Draft, Scheduled, Marks Open, Under Review, Approved, Published,
 *    Locked. Used test archive; completed test delete na ho."
 *
 * Contract:
 *  - status flow: Draft -> Scheduled -> Marks Open -> Under Review ->
 *    Approved -> Published -> Locked (no skips; each transition is an
 *    explicit action with an audit event).
 *  - Only Draft tests are editable; once Scheduled the definition is
 *    frozen (marks-entry happens against the frozen definition).
 *  - NO delete endpoint anywhere: used/completed tests are archived.
 *  - Common assessment rules baked into save-draft validation:
 *      max_marks > 0, 0 <= pass_marks <= max_marks, weight 0..100,
 *      grading scale version required, scope (campus/session/class/
 *      sections/subject) required.
 *  - Grading scale version is captured per test BEFORE any calculation.
 */

type Rows = Record<string, unknown>[];

const STATUSES = ["Draft", "Scheduled", "Marks Open", "Under Review", "Approved", "Published", "Locked"] as const;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    const testId = Number(url.searchParams.get("testId")) || 0;
    const status = text(url.searchParams.get("status") || "", 20);
    const classId = Number(url.searchParams.get("classId")) || 0;
    const subjectId = Number(url.searchParams.get("subjectId")) || 0;
    const archived = url.searchParams.get("archived") === "1";
    const qtext = text(url.searchParams.get("q") || "", 80);

    /**
     * Scope filters apply to BOTH the list and the status chips. The status
     * filter itself must NOT feed the chips — otherwise picking "Scheduled"
     * zeroes every other chip and the pipeline stops being a selector.
     */
    const scope: string[] = [];
    const scopeParams: unknown[] = [];
    if (!archived) scope.push("is_archived = 0");
    if (classId) { scope.push("class_id = ?"); scopeParams.push(classId); }
    if (subjectId) { scope.push("subject_id = ?"); scopeParams.push(subjectId); }
    if (qtext) {
      scope.push("(name LIKE ? OR test_no LIKE ? OR subject_name LIKE ? OR class_name LIKE ?)");
      const like = `%${qtext}%`;
      scopeParams.push(like, like, like, like);
    }

    /* ================= detail ================= */
    if (testId) {
      const rows = (await q("SELECT * FROM tests WHERE id = ?", [testId])) as Rows;
      const t = rows[0];
      if (!t) return NextResponse.json({ error: "That test no longer exists." }, { status: 404 });
      const events = (await q(
        "SELECT event, actor, note, created_at FROM test_events WHERE test_id = ? ORDER BY id",
        [testId],
      )) as Rows;
      return NextResponse.json({
        test: mapTest(t),
        events: events.map((e) => ({
          event: String(e.event),
          actor: String(e.actor),
          note: String(e.note || ""),
          createdAt: fmtDateTime(e.created_at),
        })),
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const where = [...scope];
    const params = [...scopeParams];
    if (status) {
      if (!STATUSES.includes(status as (typeof STATUSES)[number])) {
        return NextResponse.json({ error: "Unknown status." }, { status: 400 });
      }
      where.push("status = ?");
      params.push(status);
    }

    const tests = (await q(
      `SELECT * FROM tests
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY assessment_date DESC, id DESC
        LIMIT 300`,
      params,
    )) as Rows;
    const mapped = tests.map(mapTest);

    // Summary reads the unfiltered-by-status scope, so chips always show the
    // real distribution the user could switch to.
    const scoped = (await q(
      `SELECT status, is_archived FROM tests
        ${scope.length ? `WHERE ${scope.join(" AND ")}` : ""}
        LIMIT 300`,
      scopeParams,
    )) as Rows;
    const count = (s: string) => scoped.filter((r) => String(r.status) === s).length;
    const summary = {
      count: scoped.length,
      draft: count("Draft"),
      scheduled: count("Scheduled"),
      marksOpen: count("Marks Open"),
      underReview: count("Under Review"),
      approved: count("Approved"),
      published: count("Published"),
      locked: count("Locked"),
      archived: scoped.filter((r) => Number(r.is_archived) === 1).length,
    };

    /* ---- options ---- */
    const [years, campuses, classes, subjects, sections] = await Promise.all([
      q("SELECT id, name, status FROM academic_years ORDER BY id"),
      q("SELECT id, name, status FROM campuses WHERE status = 'Active' ORDER BY sort_order, name"),
      q("SELECT id, name, code, status FROM classes WHERE status = 'Active' ORDER BY name"),
      q("SELECT id, name, code, status FROM subjects WHERE status = 'Active' ORDER BY name"),
      q("SELECT id, class_id, name, code, status FROM sections WHERE status = 'Active' ORDER BY class_id, name"),
    ]);

    return NextResponse.json({
      tests: mapped,
      summary,
      options: {
        academicYears: (years as { id: number | string; name: string; status: string }[]).map((y) => ({
          id: Number(y.id), name: String(y.name), status: String(y.status),
        })),
        campuses: (campuses as { id: number | string; name: string }[]).map((c) => ({
          id: Number(c.id), name: String(c.name),
        })),
        classes: (classes as { id: number | string; name: string; code: string }[]).map((c) => ({
          id: Number(c.id), name: String(c.name), code: String(c.code || ""),
        })),
        subjects: (subjects as { id: number | string; name: string; code: string }[]).map((s) => ({
          id: Number(s.id), name: String(s.name), code: String(s.code || ""),
        })),
        sections: (sections as { id: number | string; class_id: number | string; name: string; code: string }[]).map((s) => ({
          id: Number(s.id), classId: Number(s.class_id), name: String(s.name), code: String(s.code || ""),
        })),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("test-list GET failed", err);
    return NextResponse.json({ error: "Tests could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ============ save-draft (create or update, only Draft) ============ */
    if (kind === "save-draft") {
      const name = text(body.name, 150).trim();
      const academicYearId = Number(body.academicYearId) || 0;
      const academicYearName = text(body.academicYearName, 60).trim();
      const term = text(body.term, 40).trim();
      const campus = text(body.campus, 100).trim();
      const classId = Number(body.classId) || 0;
      const className = text(body.className, 60).trim();
      const sectionIds = Array.isArray(body.sectionIds) ? (body.sectionIds as (string | number)[]).map(String).join(",") : text(body.sectionIds, 120).trim();
      const sectionNames = text(body.sectionNames, 255).trim();
      const subjectId = Number(body.subjectId) || 0;
      const subjectName = text(body.subjectName, 120).trim();
      const maxMarks = Number(body.maxMarks);
      // Blank is not the same as zero: an empty field must be rejected rather
      // than silently coerced to 0 by Number("").
      const passMarks = body.passMarks === null || body.passMarks === undefined || String(body.passMarks).trim() === ""
        ? NaN
        : Number(body.passMarks);
      const assessmentDate = text(body.assessmentDate, 10).trim();
      const weight = Number(body.weight);
      const gradingScale = text(body.gradingScale, 80).trim();
      const testId = Number(body.testId) || 0;

      if (!name) return bad("Test name is required.");
      if (!academicYearId) return bad("Academic session is required.");
      if (!term) return bad("Term is required.");
      if (!campus) return bad("Campus is required.");
      if (!classId) return bad("Class is required.");
      if (!sectionIds) return bad("At least one section is required.");
      if (!subjectId) return bad("Subject is required.");
      if (!Number.isFinite(maxMarks) || maxMarks <= 0) return bad("Maximum marks must be greater than 0.");
      if (!Number.isFinite(passMarks) || passMarks < 0 || passMarks > maxMarks) {
        return bad("Pass marks must be between 0 and the maximum marks.");
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(assessmentDate)) return bad("Assessment date must be YYYY-MM-DD.");
      if (!Number.isFinite(weight) || weight < 0 || weight > 100) return bad("Weight must be between 0 and 100.");
      if (!gradingScale) return bad("Grading scale version is required (select before calculation).");

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        if (testId) {
          const [exRows] = (await connection.query("SELECT status FROM tests WHERE id = ?", [testId])) as unknown as [Rows];
          const existing = exRows[0];
          if (!existing) {
            await connection.rollback();
            return bad("That test no longer exists.");
          }
          if (String(existing.status) !== "Draft") {
            await connection.rollback();
            return NextResponse.json(
              { error: `Only Draft tests can be edited (current status: ${String(existing.status)}).` },
              { status: 409 },
            );
          }
          await connection.query(
            `UPDATE tests SET name = ?, academic_year_id = ?, academic_year_name = ?, term = ?, campus = ?,
              class_id = ?, class_name = ?, section_ids = ?, section_names = ?, subject_id = ?, subject_name = ?,
              max_marks = ?, pass_marks = ?, assessment_date = ?, weight = ?, grading_scale = ?, updated_at = NOW()
             WHERE id = ?`,
            [name, academicYearId, academicYearName, term, campus, classId, className, sectionIds, sectionNames, subjectId, subjectName, maxMarks, passMarks, assessmentDate, weight, gradingScale, testId],
          );
          await connection.query(
            "INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
            [testId, "Draft updated", actor, `weight ${weight}% · max ${maxMarks}`],
          );
          await connection.commit();
          return NextResponse.json({ message: `Test ${name} draft updated.`, testId });
        }

        const [seqRows] = (await connection.query(
          "SELECT test_no FROM tests WHERE test_no LIKE ? ORDER BY id DESC LIMIT 1",
          [`TEST-${new Date().getFullYear()}-%`],
        )) as unknown as [Rows];
        const lastNo = String(seqRows[0]?.test_no ?? "").match(/(\d+)$/)?.[1];
        const testNo = `TEST-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;

        const [insResult] = (await connection.query(
          `INSERT INTO tests
             (test_no, name, academic_year_id, academic_year_name, term, campus, class_id, class_name,
              section_ids, section_names, subject_id, subject_name, max_marks, pass_marks, assessment_date,
              weight, grading_scale, status, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?)`,
          [testNo, name, academicYearId, academicYearName, term, campus, classId, className, sectionIds, sectionNames, subjectId, subjectName, maxMarks, passMarks, assessmentDate, weight, gradingScale, actor, user.id],
        )) as unknown as [{ insertId: number }];
        const newId = Number(insResult.insertId);
        await connection.query(
          "INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [newId, "Draft created", actor, `${name} · ${term} · max ${maxMarks}`],
        );
        await connection.commit();
        return NextResponse.json({ message: `${testNo} saved as Draft.`, testId: newId, testNo });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    }

    /* state transitions = admin or teacher; non-admin (staff) allowed for their own tests */
    const testId = Number(body.testId) || 0;
    if (!testId) return bad("No test selected.");
    const testRows = (await q("SELECT * FROM tests WHERE id = ?", [testId])) as Rows;
    const t = testRows[0];
    if (!t) return bad("That test no longer exists.");
    if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the creator or an administrator may act on this test." }, { status: 403 });
    }

    const note = text(body.note, 255).trim();

    const transition = async (from: string[], to: string, event: string, extraSql = "", extraParams: unknown[] = []) => {
      if (!from.includes(String(t.status))) {
        return { ok: false, error: `Cannot ${event.toLowerCase()} from status "${String(t.status)}" (allowed: ${from.join(", ")}).` };
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query("SELECT status, is_archived FROM tests WHERE id = ? FOR UPDATE", [testId]);
        const current = (rows as Rows)[0];
        if (!current || Number(current.is_archived) === 1 || !from.includes(String(current.status))) {
          await connection.rollback();
          return { ok: false, error: "This test has changed. Refresh and try again." };
        }
        if (to === "Approved" || to === "Published") {
          const [submissions] = await connection.query("SELECT 1 FROM marks_submissions WHERE test_id = ? AND status = 'Approved'", [testId]);
          if (!(submissions as Rows).length) {
            await connection.rollback();
            return { ok: false, error: "Approve the submitted marks in Marks Entry first." };
          }
        }
        await connection.query(
          `UPDATE tests SET status = ?, updated_at = NOW() ${extraSql} WHERE id = ?`,
          [to, ...extraParams, testId],
        );
        await connection.query(
          "INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [testId, event, actor, note || `${String(t.name)} -> ${to}`],
        );
        await connection.commit();
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
      return { ok: true };
    };

    /* ============ schedule ============ */
    if (kind === "schedule") {
      const r = await transition(["Draft"], "Scheduled", "Scheduled", ", scheduled_at = NOW()");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `${String(t.name)} scheduled (assessment ${fmtDate(t.assessment_date)}).` });
    }
    /* ============ open-marks ============ */
    if (kind === "open-marks") {
      const r = await transition(["Scheduled"], "Marks Open", "Marks Opened");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `Marks entry opened for ${String(t.name)}.` });
    }
    /* ============ send-review ============ */
    if (kind === "send-review") {
      const r = await transition(["Marks Open"], "Under Review", "Sent for Review");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `${String(t.name)} sent for review.` });
    }
    /* ============ approve ============ */
    if (kind === "approve") {
      const r = await transition(["Under Review"], "Approved", "Approved");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `${String(t.name)} approved.` });
    }
    /* ============ publish ============ */
    if (kind === "publish") {
      const r = await transition(["Approved"], "Published", "Published", ", published_at = NOW()");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `${String(t.name)} published (weight ${t.weight}%).` });
    }
    /* ============ lock ============ */
    if (kind === "lock") {
      const r = await transition(["Published"], "Locked", "Locked", ", locked_at = NOW()");
      if (!r.ok) return bad(r.error!);
      return NextResponse.json({ message: `${String(t.name)} locked - immutable.` });
    }
    /* ============ archive / restore ============ */
    if (kind === "archive" || kind === "restore") {
      const target = kind === "archive" ? 1 : 0;
      await q("UPDATE tests SET is_archived = ?, updated_at = NOW() WHERE id = ?", [target, testId]);
      await q("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)", [
        testId, kind === "archive" ? "Archived" : "Restored", actor, note || (kind === "archive" ? "Archived (no delete)" : "Restored"),
      ]);
      return NextResponse.json({ message: `Test ${kind === "archive" ? "archived" : "restored"}.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("test-list POST failed", err);
    return NextResponse.json({ error: "The test could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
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

function mapTest(t: Record<string, unknown>) {
  return {
    id: Number(t.id),
    testNo: String(t.test_no),
    name: String(t.name),
    academicYearId: t.academic_year_id ? Number(t.academic_year_id) : null,
    academicYearName: String(t.academic_year_name || ""),
    term: String(t.term || ""),
    campus: String(t.campus || ""),
    classId: t.class_id ? Number(t.class_id) : null,
    className: String(t.class_name || ""),
    sectionIds: String(t.section_ids || "").split(",").filter(Boolean),
    sectionNames: String(t.section_names || ""),
    subjectId: t.subject_id ? Number(t.subject_id) : null,
    subjectName: String(t.subject_name || ""),
    maxMarks: Number(t.max_marks) || 0,
    passMarks: Number(t.pass_marks) || 0,
    assessmentDate: fmtDate(t.assessment_date),
    weight: Number(t.weight) || 0,
    gradingScale: String(t.grading_scale || ""),
    status: String(t.status),
    isArchived: Number(t.is_archived) === 1,
    createdBy: String(t.created_by || ""),
    createdById: t.created_by_id ? Number(t.created_by_id) : 0,
    createdAt: fmtDateTime(t.created_at),
    updatedAt: t.updated_at ? fmtDateTime(t.updated_at) : "",
    scheduledAt: t.scheduled_at ? fmtDateTime(t.scheduled_at) : "",
    publishedAt: t.published_at ? fmtDateTime(t.published_at) : "",
    lockedAt: t.locked_at ? fmtDateTime(t.locked_at) : "",
  };
}
