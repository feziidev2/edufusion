import { combineRecordedTests } from "@/lib/combined-test-result";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Test Management > Teacher Remarks (For Combined Result) (PRD).
 *
 *   "Combined scheme/student select > consolidated performance
 *    inspect > final remark enter > approve > combined marksheet se
 *    link. Individual test remarks overwrite na hon."
 *
 * Contract:
 *  - Scheme must be Approved or Published before remarks open (that
 *    is the marksheet the remark links to: schemeNo + version).
 *  - "Consolidated performance" is computed read-only from the
 *    scheme's included tests (weights + marks) using the scheme's own
 *    missing-test rule; the grading comes from the combined scale.
 *  - Final remarks live in `combined_result_remarks` — the per-test
 *    remarks in `test_remarks` are never read-written/overwritten.
 *  - One remark per teacher per (scheme, student): retention like the
 *    particular-test module. Draft -> Submitted -> Approved (admin).
 *  - Audit trail in combined_remark_events.
 */

type Rows = Record<string, unknown>[];
const REMARKABLE_SCHEME_STATUS = ["Approved", "Published"];

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
    const isAdmin = user.role === "admin";
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= detail ================= */
    if (schemeId) {
      const sRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });

      const remarkable = REMARKABLE_SCHEME_STATUS.includes(String(s.status));
      const rosterParams: unknown[] = [String(s.class_name)];
      let campusSql = "";
      if (String(s.campus || "")) {
        campusSql = " AND campus = ?";
        rosterParams.push(String(s.campus));
      }
      const roster = (await q(
        `SELECT id, admission_no, full_name, roll_number, section FROM students
          WHERE status = 'Active' AND grade = ?${campusSql}
          ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
        rosterParams,
      )) as Rows;

      /* consolidated performance: scheme weights + marks (read-only) */
      const schemeTests = (await q(
        `SELECT st.test_id, st.test_name, st.weight, t.max_marks, t.subject_name
           FROM combined_result_scheme_tests st
           LEFT JOIN tests t ON t.id = st.test_id
          WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`,
        [schemeId],
      )) as Rows;
      const studentIds = (roster as Rows[number][]).map((r) => Number(r.id));
      const marks = (await q(
        `SELECT tm.* FROM test_marks tm
           JOIN combined_result_scheme_tests st ON st.test_id = tm.test_id AND st.scheme_id = ?
          WHERE tm.student_id IN (?)`,
        [schemeId, studentIds.length ? studentIds : [0]],
      )) as Rows;
      const rulesRows = (await q("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId])) as Rows;
      const rules = rulesRows[0] as Record<string, unknown> | undefined;
      const scaleId = rules && rules.combined_scale_id ? Number(rules.combined_scale_id) : 0;
      const bands = scaleId ? ((await q("SELECT grade, min_pct, max_pct FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [scaleId])) as Rows) : [];
      const gradeOf = (pct: number | null) => {
        if (pct === null) return "—";
        const band = (bands as Rows[number][]).find((b) => pct >= Number(b.min_pct) && pct <= Number(b.max_pct));
        return band ? String(band.grade) : "—";
      };

      const consolidatedFor = (studentId: number) => {
        const { detail, percentage } = combineRecordedTests(schemeTests, marks, studentId, rules);
        return {
          tests: detail.map((item) => ({ ...item, entryStatus: item.status === "NotEntered" ? null : item.status })),
          enteredCount: detail.filter((item) => item.status === "Entered").length,
          combinedPercentage: percentage,
          combinedGrade: gradeOf(percentage),
          rule: String(rules?.missing_test_rule || "Skip weight (redistribute)"),
        };
      };
      /* individual per-test remark rows (inspect only — never touched here) */
      const testIds = (schemeTests as Rows[number][]).map((x) => Number(x.test_id));
      const individualRows = testIds.length
        ? ((await q(`SELECT student_id, COUNT(*) n FROM test_remarks WHERE test_id IN (${testIds.map(() => "?").join(",")}) GROUP BY student_id`, testIds)) as Rows)
        : [];
      const individualCountOf = (studentId: number) =>
        Number((individualRows as Rows[number][]).find((x) => Number(x.student_id) === studentId)?.n ?? 0);

      /* per-student: my remark + peers' approved remarks (retained) */
      const remarks = (await q("SELECT * FROM combined_result_remarks WHERE scheme_id = ? ORDER BY id", [schemeId])) as Rows;
      const groupFor = (studentId: number) => {
        const mine = (remarks as Rows[number][]).find((r) => Number(r.student_id) === studentId && Number(r.entered_by_id) === Number(user.id)) ?? null;
        const peers = (remarks as Rows[number][]).filter((r) => Number(r.student_id) === studentId && Number(r.entered_by_id) !== Number(user.id) && String(r.status) === "Approved");
        return { mine: mine ? mapRemark(mine) : null, peers: peers.map(mapRemark) };
      };

      /* reviewer queue: every submitted remark in the scheme (admin only) */
      const nameById = new Map<number, { fullName: string; admissionNo: string }>();
      if (isAdmin) {
        const submittedIds = (remarks as Rows[number][]).filter((r) => String(r.status) === "Submitted").map((r) => Number(r.student_id));
        if (submittedIds.length) {
          const people = (await q(`SELECT id, full_name, admission_no FROM students WHERE id IN (${submittedIds.map(() => "?").join(",")})`, submittedIds)) as Rows;
          for (const p of people as Rows[number][]) nameById.set(Number(p.id), { fullName: String(p.full_name || "Student"), admissionNo: String(p.admission_no || "") });
        }
      }
      const submitted = isAdmin
        ? (remarks as Rows[number][]).filter((r) => String(r.status) === "Submitted").map((r) => ({
            ...mapRemark(r),
            studentId: Number(r.student_id),
            studentName: nameById.get(Number(r.student_id))?.fullName ?? "Student",
            admissionNo: nameById.get(Number(r.student_id))?.admissionNo ?? "",
          }))
        : [];

      const events = (await q("SELECT event, actor, note, created_at FROM combined_remark_events WHERE scheme_id = ? ORDER BY id DESC LIMIT 50", [schemeId])) as Rows;

      return NextResponse.json({
        scheme: { id: Number(s.id), schemeNo: String(s.scheme_no), name: String(s.name), className: String(s.class_name), term: String(s.term || ""), campus: String(s.campus || ""), status: String(s.status), version: Number(s.version) || 1, createdBy: String(s.created_by || "") },
        remarkable,
        parentVisible: String(s.status) === "Published",
        students: (roster as Rows[number][]).map((r) => {
          const sid = Number(r.id);
          const g = groupFor(sid);
          return {
            studentId: sid,
            admissionNo: String(r.admission_no || ""),
            fullName: String(r.full_name || ""),
            rollNumber: String(r.roll_number || ""),
            section: String(r.section || ""),
            consolidated: consolidatedFor(sid),
            individualRemarkCount: individualCountOf(sid),
            mine: g.mine,
            peers: g.peers,
          };
        }),
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: fmtDateTime(e.created_at) })),
        submitted,
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const schemes = (await q(
      `SELECT s.*,
              (SELECT COUNT(*) FROM combined_result_remarks cr WHERE cr.scheme_id = s.id) AS remark_count,
              (SELECT COUNT(*) FROM combined_result_remarks cr WHERE cr.scheme_id = s.id AND cr.status = 'Submitted') AS pending_count
         FROM combined_result_schemes s
        WHERE s.status IN ('Approved','Published')
        ORDER BY s.published_at DESC, s.approved_at DESC, s.id DESC
        LIMIT 100`,
    )) as Rows;
    const mapped = (schemes as Rows[number][]).map((s) => ({
      id: Number(s.id),
      schemeNo: String(s.scheme_no),
      name: String(s.name),
      className: String(s.class_name || ""),
      term: String(s.term || ""),
      campus: String(s.campus || ""),
      status: String(s.status),
      version: Number(s.version) || 1,
      remarkCount: Number(s.remark_count) || 0,
      pendingCount: Number(s.pending_count) || 0,
      parentVisible: String(s.status) === "Published",
    }));

    return NextResponse.json({
      schemes: mapped,
      summary: {
        toWrite: mapped.filter((x) => x.remarkCount === 0).length,
        pendingReview: mapped.reduce((a, x) => a + x.pendingCount, 0),
        parentVisible: mapped.filter((x) => x.parentVisible).length,
        total: mapped.length,
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("combined-remarks GET failed", err);
    return NextResponse.json({ error: "Schemes could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 30);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const review = kind === "approve-remarks" || kind === "return-remark";
    if (!review && kind !== "save-remark" && kind !== "submit-remark") return bad(`Unknown request kind "${kind}".`);
    if (review && !isAdmin) return NextResponse.json({ error: "Only a reviewer (administrator) can review remarks." }, { status: 403 });

    const schemeId = Number(body.schemeId) || 0;
    if (!schemeId) return bad("No scheme selected.");

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const q = (sql: string, execParams: unknown[] = []) => connection.query(sql, execParams).then(([r]) => r as Rows);

      const sRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
      const s = sRows[0] as Record<string, unknown> | undefined;
      if (!s) return bad("That scheme no longer exists.");
      if (!REMARKABLE_SCHEME_STATUS.includes(String(s.status))) {
        return bad(`Remarks open once the combined scheme is approved (current: ${String(s.status)}).`);
      }

      /* ============ save-remark / submit-remark ============ */
      if (kind === "save-remark" || kind === "submit-remark") {
        const studentId = Number(body.studentId) || 0;
        if (!studentId) return bad("Select a student.");
        const classRemarks = text(body.classRemarks, 500).trim();
        const strengths = text(body.strengths, 500).trim();
        const improvements = text(body.improvements, 500).trim();
        const studentRows = (await q("SELECT id, full_name FROM students WHERE id = ?", [studentId])) as Rows;
        if (!studentRows[0]) return bad("That student no longer exists.");

        const hasContent = Boolean(classRemarks || strengths || improvements);
        const existingRows = (await q(
          "SELECT class_remarks, strengths, improvements, status FROM combined_result_remarks WHERE scheme_id = ? AND student_id = ? AND entered_by_id = ? FOR UPDATE",
          [schemeId, studentId, user.id],
        )) as Rows;
        const existing = existingRows[0] as Record<string, unknown> | undefined;
        if (!hasContent) return bad("Write at least one of: final remarks, strengths, improvement notes.");
        /* Draft -> Submitted -> Approved: only a Draft can be edited, so a
           submitted remark is never silently downgraded by a later save. */
        if (existing && String(existing.status) !== "Draft") {
          return conflict(existing.status === "Approved"
            ? "Approved remarks are locked. The reviewer can return them for changes."
            : "This remark is with the reviewer. Wait for it to be returned or approved.");
        }

        const status = kind === "submit-remark" ? "Submitted" : "Draft";
        await q(
          `INSERT INTO combined_result_remarks
             (scheme_id, student_id, class_remarks, strengths, improvements, status, entered_by, entered_by_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE class_remarks = VALUES(class_remarks), strengths = VALUES(strengths),
             improvements = VALUES(improvements), status = VALUES(status), updated_at = NOW()`,
          [schemeId, studentId, classRemarks, strengths, improvements, status, actor, user.id],
        );
        await q(
          "INSERT INTO combined_remark_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [schemeId, kind === "submit-remark" ? "Combined remark submitted for review" : "Combined remark saved as draft", actor, `${String(studentRows[0].full_name)} · ${String(s.scheme_no)}`],
        );
        await connection.commit();
        return NextResponse.json({ message: `Final remark ${status === "Draft" ? "saved as draft" : "submitted for review"} for ${String(studentRows[0].full_name)}.` });
      }

      /* ============ approve-remarks / return-remark ============ */
      const ids = Array.isArray(body.remarkIds) ? (body.remarkIds as unknown[]).map(Number) : [];
      if ((body.remarkIds !== undefined && (!Array.isArray(body.remarkIds) || !ids.length)) ||
          ids.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) {
        return bad("Select valid submitted remarks.");
      }
      const reason = text(body.note, 220).trim();
      if (kind === "return-remark" && (ids.length !== 1 || reason.length < 5)) {
        return bad("Choose one remark and enter a correction note of at least 5 characters.");
      }
      const pending = await q(
        `SELECT id, student_id FROM combined_result_remarks WHERE scheme_id = ? AND status = 'Submitted'${ids.length ? " AND id IN (?)" : ""} FOR UPDATE`,
        ids.length ? [schemeId, ids] : [schemeId],
      );
      if (!pending.length || (ids.length && pending.length !== ids.length)) {
        return conflict("One or more remarks are no longer submitted. Refresh the review queue.");
      }
      const approved = kind === "approve-remarks";
      await connection.query(
        `UPDATE combined_result_remarks SET status = ?, reviewed_by = ?, reviewed_at = NOW(), updated_at = NOW()
          WHERE scheme_id = ? AND id IN (?)`,
        [approved ? "Approved" : "Draft", actor, schemeId, pending.map((row) => Number(row.id))],
      );
      for (const row of pending) {
        await connection.query(
          "INSERT INTO combined_remark_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [schemeId, approved ? "Combined remark approved" : "Combined remark returned for changes", actor,
            `Remark #${Number(row.id)} (marksheet ${String(s.scheme_no)} v${Number(s.version)})${reason ? " · " + reason : ""}`],
        );
      }
      await connection.commit();
      return NextResponse.json({
        message: approved
          ? `${pending.length} remark(s) approved and linked to ${String(s.scheme_no)} v${Number(s.version)}.`
          : "Remark returned to the author's draft.",
      });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    console.error("combined-remarks POST failed", err);
    return NextResponse.json({ error: "The remarks could not be saved." }, { status: 500 });
  }
}

function conflict(error: string) {
  return NextResponse.json({ error }, { status: 409 });
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function mapRemark(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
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

/* mysql2 pool returns Date objects; calendar dates must be local (ISO shifts the day). */
function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
