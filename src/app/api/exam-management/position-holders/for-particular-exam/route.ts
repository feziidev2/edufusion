import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Exam Management > Position Holders (For Particular Exam) (PRD).
 *
 *   "Exam/class > eligible approved students > configured tie and
 *    ranking policy > preview > approve/publish. Withheld or incomplete
 *    students separately listed hon."
 *
 * Contract:
 *  - Rankable source = marks entered on the exam; eligible students pass
 *    the eligibility rule. Withheld / incomplete (not entered) / absent /
 *    exempt students are separately listed with their reason — the
 *    preview is transparent, they never occupy a rank silently.
 *  - Ties: `Equal rank (1-1-3)` keeps the same position_no, or a
 *    declared tie-breaker (roll number ascent) with the decision written
 *    into `tie_note`. No hidden manual preference: ordering is
 *    deterministic and recorded.
 *  - Lifecycle per version: calculate -> Draft, approve (coordinator or
 *    admin) -> Approved (frozen, recalculation blocked), publish ->
 *    Published with results. A Published run is only superseded by a new
 *    version. Audit through the exam's `exam_events` trail
 *    (`event LIKE 'Position%'`).
 */

type Rows = Record<string, unknown>[];

const RULES = {
  eligibility: ["All entered students", "Passing students only"] as const,
  tie: ["Equal rank (1-1-3)", "Tie-breaker: roll number"] as const,
  special: ["Exclude absent & exempt", "Absent shown last (no rank)"] as const,
};

type RankedRow = {
  positionNo: number | null; studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  obtained: number | null; percentage: number | null; tieNote: string; eligible: boolean; reason: string;
};

function parseRules(body: Record<string, unknown>) {
  const r = (body.rules as Record<string, unknown> | undefined) ?? {};
  const eligibility = RULES.eligibility.includes(r.eligibilityRule as never) ? String(r.eligibilityRule) : RULES.eligibility[0];
  const tie = RULES.tie.includes(r.tiePolicy as never) ? String(r.tiePolicy) : RULES.tie[0];
  const special = RULES.special.includes(r.specialTreatment as never) ? String(r.specialTreatment) : RULES.special[0];
  const topCount = Math.min(Math.max(Number(r.topCount) || 3, 1), 10);
  return { eligibility, tie, special, topCount };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const examId = Number(url.searchParams.get("examId")) || 0;
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND (created_by_id = ? OR coordinator = ?)";
    const mineParams = isAdmin ? [] : [user.id, user.name];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= exam detail: runs + audit ================= */
    if (examId) {
      const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
      const e = eRows[0] as Record<string, unknown> | undefined;
      if (!e) return NextResponse.json({ error: "That exam no longer exists." }, { status: 404 });
      if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
        return NextResponse.json({ error: "This exam belongs to another coordinator." }, { status: 403 });
      }
      const holderRows = (await q("SELECT * FROM exam_position_holders WHERE exam_id = ? ORDER BY version DESC, position_no", [examId])) as Rows;
      const events = (await q(
        "SELECT event, actor, note, happened_at AS created_at FROM exam_events WHERE exam_id = ? AND event LIKE 'Position%' ORDER BY id DESC LIMIT 50",
        [examId],
      )) as Rows;
      return NextResponse.json({
        exam: mapExam(e),
        holders: holderRows.map(mapHolder),
        rules: lastRules(holderRows),
        events: events.map((ev) => ({ event: String(ev.event), actor: String(ev.actor), note: String(ev.note || ""), createdAt: fmtDateTime(ev.created_at) })),
        canApprove: isAdmin || (Boolean(String(e.coordinator || "")) && String(e.coordinator) === String(user.name || "")),
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    /* PRD: rank on approved (or later) exams only */
    const exams = (await q(
      `SELECT * FROM exams WHERE is_archived = 0${mineSql} AND status IN ('Approved','Published','Locked')
        ORDER BY assessment_date DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const holderRows = (await q(`SELECT * FROM exam_position_holders WHERE 1=1${mineSql} ORDER BY version DESC, position_no`, mineParams)) as Rows;
    const grouped = new Map<string, Rows[number][]>();
    for (const h of holderRows as Rows[number][]) {
      const key = `${Number(h.exam_id)}|v${Number(h.version)}`;
      (grouped.get(key) ?? grouped.set(key, []).get(key)!).push(h);
    }
    const runs = [...grouped.values()].map((rows) => ({
      examId: Number(rows[0].exam_id),
      examName: String(rows[0].exam_name),
      className: String(rows[0].class_name),
      subjectName: String(rows[0].subject_name),
      version: Number(rows[0].version),
      status: String(rows[0].status),
      positions: rows.length,
      excludedCount: Number(rows[0].excluded_count),
      eligibleCount: Number(rows[0].eligible_count),
      approvedBy: String(rows[0].approved_by || ""),
      approvedAt: rows[0].approved_at ? fmtDateTime(rows[0].approved_at) : "",
      publishedAt: rows[0].published_at ? fmtDateTime(rows[0].published_at) : "",
      createdBy: String(rows[0].created_by || ""),
    }));
    return NextResponse.json({
      exams: exams.map(mapExam),
      runs,
      summary: { drafts: runs.filter((r) => r.status === "Draft").length, approved: runs.filter((r) => r.status === "Approved").length, published: runs.filter((r) => r.status === "Published").length, exams: exams.length },
      userRole: user.role,
    });
  } catch (err) {
    console.error("exam position-holders GET failed", err);
    return NextResponse.json({ error: "Exams could not be loaded." }, { status: 500 });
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
    const logEvent = (examId: number, event: string, note: string) =>
      q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, event, actor, note]);

    const examId = Number(body.examId) || 0;
    if (!examId) return bad("Select the exam.");
    const eRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
    const e = eRows[0] as Record<string, unknown> | undefined;
    if (!e) return bad("That exam no longer exists.");
    if (!isAdmin && Number(e.created_by_id) !== Number(user.id) && String(e.coordinator || "") !== String(user.name || "")) {
      return NextResponse.json({ error: "Only the exam's coordinator or an administrator may rank this exam." }, { status: 403 });
    }
    if (!["Approved", "Published", "Locked"].includes(String(e.status))) {
      return bad(`Exam is ${String(e.status)} — ranks are calculated on Approved / Published / Locked exams only.`);
    }
    const rules = parseRules(body);
    const ranked = await rankExam(q, e, rules);

    /* ============ preview (no writes) ============ */
    if (kind === "preview") {
      return NextResponse.json({
        preview: {
          eligible: ranked.eligible.map((r) => ({ ...r })),
          excluded: ranked.excluded,
          eligibleCount: ranked.eligible.length,
          excludedCount: ranked.excluded.length,
          topCount: rules.topCount,
        },
      });
    }

    /* ============ calculate (Draft run) ============ */
    if (kind === "calculate") {
      if (!ranked.eligible.length) return bad("No eligible students for these rules — cannot calculate ranks.");
      const existing = (await q("SELECT DISTINCT version, status FROM exam_position_holders WHERE exam_id = ? ORDER BY version DESC LIMIT 1", [examId])) as Rows;
      const last = existing[0] as Record<string, unknown> | undefined;
      let version = 1;
      if (last) {
        if (String(last.status) === "Approved") {
          return bad(`Version ${Number(last.version)} is Approved (frozen) — it must be published before ranks can change.`);
        }
        version = String(last.status) === "Draft" ? Number(last.version) : Number(last.version) + 1;
      }

      /* draft rows refresh in place; published runs never mutate (new version) */
      await q("DELETE FROM exam_position_holders WHERE exam_id = ? AND version = ?", [examId, version]);
      const holders = ranked.eligible.slice(0, rules.topCount);
      for (const h of holders) {
        await q(
          `INSERT INTO exam_position_holders
             (exam_id, exam_name, class_name, subject_name, max_marks, pass_marks, position_no, student_id, admission_no, full_name, section, roll_number,
              obtained, percentage, tie_note, status, version, eligibility_rule, tie_policy, special_rule, eligible_count, excluded_count, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [examId, String(e.name), String(e.class_name), String(e.subject_name), Number(e.max_marks), Number(e.pass_marks),
           h.positionNo, h.studentId, h.admissionNo, h.fullName, h.section, h.rollNumber,
           h.obtained, h.percentage, h.tieNote, version, rules.eligibility, rules.tie, rules.special,
           ranked.eligible.length, ranked.excluded.length, actor, user.id],
        );
      }
      await logEvent(examId, "Position ranks calculated", `v${version} · top ${holders.length}/${ranked.eligible.length} · ${rules.eligibility} · ${rules.tie} · ${rules.special}`);
      return NextResponse.json({ message: `Ranks v${version} calculated (DRAFT) — ${holders.length} positions, ${ranked.excluded.length} separately listed with reasons.`, version });
    }

    /* ---- approve / publish operate on the latest run ---- */
    const runRows = (await q("SELECT * FROM exam_position_holders WHERE exam_id = ? ORDER BY version DESC, position_no", [examId])) as Rows;
    if (!runRows[0]) return bad("No ranks calculated for this exam yet.");
    const version = Number(runRows[0].version);
    const run = (runRows as Rows[number][]).filter((r) => Number(r.version) === version);

    /* ============ approve (coordinator/admin gate) ============ */
    if (kind === "approve") {
      const isCoordinator = Boolean(String(e.coordinator || "") && String(e.coordinator) === String(user.name || ""));
      if (!isAdmin && !isCoordinator) {
        return NextResponse.json({ error: "Only the exam's coordinator or an administrator can approve positions." }, { status: 403 });
      }
      if (String(run[0].status) !== "Draft") return bad(`Only Draft ranks can be approved (current: ${String(run[0].status)}).`);
      await q("UPDATE exam_position_holders SET status = 'Approved', approved_by = ?, approved_at = NOW(), updated_at = NOW() WHERE exam_id = ? AND version = ?", [actor, examId, version]);
      const ties = (run as Rows[number][]).filter((r) => String(r.tie_note)).length;
      await logEvent(examId, "Position ranks approved", `v${version} · frozen · ${ties} tie decision(s) recorded`);
      return NextResponse.json({ message: `Ranks v${version} approved (frozen). Publish to share results.` });
    }

    /* ============ publish with results ============ */
    if (kind === "publish") {
      const isCoordinator = Boolean(String(e.coordinator || "") && String(e.coordinator) === String(user.name || ""));
      if (!isAdmin && !isCoordinator) {
        return NextResponse.json({ error: "Only the exam's coordinator or an administrator can publish positions." }, { status: 403 });
      }
      if (String(run[0].status) !== "Approved") return bad(`Only Approved ranks can be published (current: ${String(run[0].status)}).`);
      await q("UPDATE exam_position_holders SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE exam_id = ? AND version = ?", [examId, version]);
      await logEvent(examId, "Position ranks published with results", `v${version} · top ${run.length} visible`);
      return NextResponse.json({ message: `Ranks v${version} published with results — top ${run.length} positions visible.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam position-holders POST failed", err);
    return NextResponse.json({ error: "The ranking could not be computed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* deterministic ranking — no hidden preference, ties explained */
async function rankExam(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, e: Record<string, unknown>, rules: ReturnType<typeof parseRules>) {
  const roster = (await q(
    `SELECT id, admission_no, full_name, roll_number, section FROM students
      WHERE status = 'Active' AND grade = ? AND section IN (?)
      ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
    [String(e.class_name), String(e.section_names || "").split(",").map((x) => x.trim()).filter(Boolean)],
  )) as Rows;
  const marks = (await q("SELECT * FROM exam_marks WHERE exam_id = ?", [Number(e.id)])) as Rows;
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const max = Number(e.max_marks) || 0;

  const eligible: RankedRow[] = [];
  const excluded: { fullName: string; reason: string }[] = [];
  for (const r of roster as Rows[number][]) {
    const m = (marks as Rows[number][]).find((mk) => Number(mk.student_id) === Number(r.id));
    const obtained = m && m.obtained !== null && m.obtained !== undefined ? Number(m.obtained) : null;
    const status = m && m.entry_status ? String(m.entry_status) : "";
    const base = {
      studentId: Number(r.id), admissionNo: String(r.admission_no || ""), fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""), section: String(r.section || ""), obtained, tieNote: "",
    };
    if (status) {
      /* special statuses (Absent / Exempt / Withheld) never occupy a rank and
         follow the configured absent-treatment rule. Checked BEFORE the
         "no marks" branch, because an absent row also carries no obtained
         value — otherwise this rule would never apply. */
      const shownLast = rules.special === "Absent shown last (no rank)";
      excluded.push({ fullName: base.fullName, reason: shownLast ? `${status} — shown last (no rank)` : `${status} (excluded)` });
      continue;
    }
    if (obtained === null) {
      /* Withheld / incomplete students are listed separately, never ranked */
      excluded.push({ fullName: base.fullName, reason: "Not Entered (incomplete)" });
      continue;
    }
    if (rules.eligibility === "Passing students only" && obtained < Number(e.pass_marks)) {
      excluded.push({ fullName: base.fullName, reason: "Below pass marks" });
      continue;
    }
    eligible.push({ ...base, percentage: max > 0 ? round2((obtained / max) * 100) : null, positionNo: null, eligible: true, reason: "" });
  }

  /* sort: marks desc; within a tie either equal rank or recorded tie-breaker.
     Ordering is fully deterministic — roll number (numeric when possible),
     then full name, then student id. No hidden manual preference. */
  const rollKey = (roll: string) => {
    const n = Number(String(roll).trim());
    return Number.isFinite(n) && String(roll).trim() !== "" ? n : Number.POSITIVE_INFINITY;
  };
  eligible.sort((a, b) => {
    if (b.obtained !== a.obtained) return (b.obtained ?? 0) - (a.obtained ?? 0);
    const ra = rollKey(a.rollNumber);
    const rb = rollKey(b.rollNumber);
    if (ra !== rb) return ra - rb;
    if (a.rollNumber !== b.rollNumber) return a.rollNumber.localeCompare(b.rollNumber);
    if (a.fullName !== b.fullName) return a.fullName.localeCompare(b.fullName);
    return a.studentId - b.studentId;
  });
  let position = 0;
  let prevObtained: number | null = null;
  const equalRankMode = rules.tie.startsWith("Equal");
  const tieGroups = new Set<number>();
  eligible.forEach((row, i) => {
    if (equalRankMode) {
      if (prevObtained !== null && row.obtained === prevObtained) {
        row.positionNo = position;
        for (const other of eligible) {
          if (other.studentId !== row.studentId && other.obtained === row.obtained && other.positionNo === position) tieGroups.add(position);
        }
      } else {
        position = i + 1;
        row.positionNo = position;
      }
      prevObtained = row.obtained;
    } else {
      position = i + 1;
      row.positionNo = position;
      /* declared tie-breaker note */
      if (prevObtained !== null && row.obtained === prevObtained) row.tieNote = `Tie broken by roll number (${row.rollNumber || "no roll"})`;
      prevObtained = row.obtained;
    }
  });
  /* visible tie explanation for Equal rank mode */
  for (const row of eligible) {
    if (equalRankMode && tieGroups.has(row.positionNo!)) row.tieNote = `Equal rank ${row.positionNo} (tied marks)`;
  }
  return { eligible, excluded };
}

function mapExam(e: Record<string, unknown>) {
  return {
    id: Number(e.id),
    examNo: String(e.exam_no || ""),
    name: String(e.name || ""),
    examType: String(e.exam_type || ""),
    className: String(e.class_name || ""),
    sectionNames: String(e.section_names || ""),
    subjectName: String(e.subject_name || ""),
    maxMarks: Number(e.max_marks) || 0,
    passMarks: Number(e.pass_marks) || 0,
    assessmentDate: fmtDate(e.assessment_date),
    status: String(e.status || ""),
    coordinator: String(e.coordinator || ""),
  };
}

function lastRules(holderRows: Rows) {
  const rows = holderRows as Rows[number][];
  const first = rows[0];
  if (!first) return null;
  /* the saved run holds exactly the positions it created — that count is the
     real "top N", not the highest position number (a short rank list would
     otherwise shrink the configured top N on the next open). */
  const version = Number(first.version);
  const inVersion = rows.filter((r) => Number(r.version) === version);
  return {
    eligibilityRule: String(first.eligibility_rule),
    tiePolicy: String(first.tie_policy),
    specialTreatment: String(first.special_rule),
    topCount: Math.min(Math.max(inVersion.length || 3, 1), 10),
  };
}

function mapHolder(h: Record<string, unknown>) {
  return {
    id: Number(h.id),
    examId: Number(h.exam_id),
    positionNo: Number(h.position_no),
    studentId: Number(h.student_id),
    admissionNo: String(h.admission_no || ""),
    fullName: String(h.full_name || ""),
    section: String(h.section || ""),
    rollNumber: String(h.roll_number || ""),
    obtained: h.obtained === null ? null : Number(h.obtained),
    percentage: h.percentage === null ? null : Number(h.percentage),
    tieNote: String(h.tie_note || ""),
    status: String(h.status || ""),
    version: Number(h.version) || 1,
    eligibilityRule: String(h.eligibility_rule || ""),
    tiePolicy: String(h.tie_policy || ""),
    specialRule: String(h.special_rule || ""),
    eligibleCount: Number(h.eligible_count) || 0,
    excludedCount: Number(h.excluded_count) || 0,
    approvedBy: String(h.approved_by || ""),
    approvedAt: h.approved_at ? fmtDateTime(h.approved_at) : "",
    publishedAt: h.published_at ? fmtDateTime(h.published_at) : "",
  };
}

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
