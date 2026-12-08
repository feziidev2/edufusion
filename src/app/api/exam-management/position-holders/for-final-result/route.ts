import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { calculateFinalResults } from "@/lib/final-exam-results";

/**
 * Exam Management > Position Holders (For Final Result) (PRD).
 *
 *   "Final scheme/class > final weighted result rank > ties/exclusions
 *    verify > approve/publish. Position class-wide hai ya section-wide,
 *    heading mein show karein."
 *
 * Contract:
 *  - Schemes must be Approved or Published (a Draft scheme = 400).
 *  - Ranking base is ALWAYS the scheme's final weighted percentage
 *    (included exam weights + missing-result rule + combined scale) —
 *    the same math as the final tabulation sheet and Assign Grades For
 *    Final Result. Raw marks are never compared across exams.
 *  - Rank scope is configured per run: `Class-wide` or `Section-wise`;
 *    it is stored with the run and shown in the heading/board. Under
 *    Section-wise every section ranks independently.
 *  - Ties: equal rank (1-1-3) or declared tie-breaker (roll number
 *    ascent) written into `tie_note`. No manual preference anywhere.
 *  - Lifecycle per version: calculate -> Draft, principal/admin approve
 *    -> Approved (frozen, recalculation blocked), publish -> Published.
 *    Audit through exam_final_position_events.
 */

type Rows = Record<string, unknown>[];

const RULES = {
  eligibility: ["All computed students", "Passing results only"] as const,
  tie: ["Equal rank (1-1-3)", "Tie-breaker: roll number"] as const,
  scope: ["Class-wide", "Section-wise"] as const,
};

type RankedRow = {
  positionNo: number | null; studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  finalPercentage: number | null; grade: string; tieNote: string; eligible: boolean; reason: string;
  examsEntered: number; examsTotal: number;
};

function parseRules(body: Record<string, unknown>) {
  const r = (body.rules as Record<string, unknown> | undefined) ?? {};
  const eligibility = RULES.eligibility.includes(r.eligibilityRule as never) ? String(r.eligibilityRule) : RULES.eligibility[0];
  const tie = RULES.tie.includes(r.tiePolicy as never) ? String(r.tiePolicy) : RULES.tie[0];
  const scope = RULES.scope.includes(r.rankScope as never) ? String(r.rankScope) : RULES.scope[0];
  const topCount = Math.min(Math.max(Number(r.topCount) || 3, 1), 10);
  return { eligibility, tie, scope, topCount };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ================= scheme detail: runs + audit ================= */
    if (schemeId) {
      const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
      const sc = scRows[0] as Record<string, unknown> | undefined;
      if (!sc) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });
      if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
      }
      const holderRows = (await q("SELECT * FROM exam_final_position_holders WHERE scheme_id = ? ORDER BY version DESC, position_no", [schemeId])) as Rows;
      const events = (await q(
        "SELECT event, actor, note, created_at FROM exam_final_position_events WHERE scheme_id = ? ORDER BY id DESC LIMIT 50",
        [schemeId],
      )) as Rows;
      return NextResponse.json({
        scheme: mapScheme(sc),
        holders: holderRows.map(mapHolder),
        rules: lastRules(holderRows),
        events: events.map((e) => ({ event: String(e.event), actor: String(e.actor), note: String(e.note || ""), createdAt: fmtDateTime(e.created_at) })),
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const schemes = (await q(
      `SELECT * FROM exam_final_schemes WHERE status IN ('Approved','Published')${mineSql}
        ORDER BY updated_at DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const holderRows = (await q(`SELECT * FROM exam_final_position_holders WHERE 1=1${mineSql} ORDER BY version DESC, position_no`, mineParams)) as Rows;
    const grouped = new Map<string, Rows[number][]>();
    for (const h of holderRows as Rows[number][]) {
      const key = `${Number(h.scheme_id)}|v${Number(h.version)}`;
      (grouped.get(key) ?? grouped.set(key, []).get(key)!).push(h);
    }
    const runs = [...grouped.values()].map((rows) => ({
      schemeId: Number(rows[0].scheme_id),
      schemeName: String(rows[0].scheme_name),
      className: String(rows[0].class_name),
      term: String(rows[0].term),
      rankScope: String(rows[0].rank_scope || "Class-wide"),
      version: Number(rows[0].version),
      status: String(rows[0].status),
      positions: rows.length,
      eligibleCount: Number(rows[0].eligible_count),
      excludedCount: Number(rows[0].excluded_count),
      approvedBy: String(rows[0].approved_by || ""),
      publishedAt: rows[0].published_at ? fmtDateTime(rows[0].published_at) : "",
    }));
    return NextResponse.json({
      schemes: schemes.map(mapScheme),
      runs,
      summary: { drafts: runs.filter((r) => r.status === "Draft").length, approved: runs.filter((r) => r.status === "Approved").length, published: runs.filter((r) => r.status === "Published").length, schemes: schemes.length },
      userRole: user.role,
    });
  } catch (err) {
    console.error("exam final position-holders GET failed", err);
    return NextResponse.json({ error: "Schemes could not be loaded." }, { status: 500 });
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
    const logEvent = (schemeId: number, event: string, note: string) =>
      q("INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)", [schemeId, event, actor, note]);

    const schemeId = Number(body.schemeId) || 0;
    if (!schemeId) return bad("Select the scheme.");
    const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
    const sc = scRows[0] as Record<string, unknown> | undefined;
    if (!sc) return bad("That scheme no longer exists.");
    if (!["Approved", "Published"].includes(String(sc.status))) {
      return bad(`Scheme is ${String(sc.status)} — ranks are calculated on Approved / Published schemes only.`);
    }
    if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the scheme owner or an administrator may rank this scheme." }, { status: 403 });
    }
    const rules = parseRules(body);
    const ranked = await rankScheme(q, sc, rules);

    /* ============ preview (no writes) ============ */
    if (kind === "preview") {
      return NextResponse.json({
        preview: { eligible: ranked.eligible, excluded: ranked.excluded, eligibleCount: ranked.eligible.length, excludedCount: ranked.excluded.length, topCount: rules.topCount, rankScope: rules.scope },
      });
    }

    /* ============ calculate (Draft run) ============ */
    if (kind === "calculate") {
      if (!ranked.eligible.length) return bad("No computed students for these rules — cannot calculate ranks.");
      const existing = (await q("SELECT DISTINCT version, status FROM exam_final_position_holders WHERE scheme_id = ? ORDER BY version DESC LIMIT 1", [schemeId])) as Rows;
      const last = existing[0] as Record<string, unknown> | undefined;
      let version = 1;
      if (last) {
        if (String(last.status) === "Approved") {
          return bad(`Version ${Number(last.version)} is Approved (frozen) — publish it before ranks can change.`);
        }
        version = String(last.status) === "Draft" ? Number(last.version) : Number(last.version) + 1;
      }

      await q("DELETE FROM exam_final_position_holders WHERE scheme_id = ? AND version = ?", [schemeId, version]);
      const holders = ranked.eligible.slice(0, rules.topCount);
      for (const h of holders) {
        await q(
          `INSERT INTO exam_final_position_holders
             (scheme_id, scheme_no, scheme_name, class_name, term, campus, scheme_version, rank_scope, position_no, student_id, admission_no, full_name, section, roll_number,
              final_percentage, grade, exams_entered, exams_total, tie_note, status, version, eligibility_rule, tie_policy, eligible_count, excluded_count, top_count, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [schemeId, String(sc.scheme_no), String(sc.name), String(sc.class_name), String(sc.term), String(sc.campus), Number(sc.version), rules.scope,
           h.positionNo, h.studentId, h.admissionNo, h.fullName, h.section, h.rollNumber,
           h.finalPercentage, h.grade, h.examsEntered, h.examsTotal, h.tieNote, version, rules.eligibility, rules.tie,
           ranked.eligible.length, ranked.excluded.length, rules.topCount, actor, user.id],
        );
      }
      await logEvent(schemeId, "Position ranks calculated", `v${version} · top ${holders.length}/${ranked.eligible.length} · ${rules.scope} · ranking base: final weighted % · ${rules.eligibility} · ${rules.tie}`);
      return NextResponse.json({ message: `Ranks v${version} calculated (DRAFT) on final weighted %% — ${holders.length} positions (${rules.scope}), ${ranked.excluded.length} excluded with reasons.`.replace("%%", "%"), version });
    }

    /* ---- approve / publish operate on the latest run ---- */
    const runRows = (await q("SELECT * FROM exam_final_position_holders WHERE scheme_id = ? ORDER BY version DESC, position_no", [schemeId])) as Rows;
    if (!runRows[0]) return bad("No ranks calculated for this scheme yet.");
    const version = Number(runRows[0].version);
    const run = (runRows as Rows[number][]).filter((r) => Number(r.version) === version);

    /* ============ approve (principal/admin only) ============ */
    if (kind === "approve") {
      if (!isAdmin) return NextResponse.json({ error: "Only the principal (administrator) can approve final result positions." }, { status: 403 });
      if (String(run[0].status) !== "Draft") return bad(`Only Draft ranks can be approved (current: ${String(run[0].status)}).`);
      await q("UPDATE exam_final_position_holders SET status = 'Approved', approved_by = ?, approved_at = NOW(), updated_at = NOW() WHERE scheme_id = ? AND version = ?", [actor, schemeId, version]);
      const ties = run.filter((r) => String(r.tie_note)).length;
      await logEvent(schemeId, "Position ranks approved", `v${version} · frozen · ${String(run[0].rank_scope)} · ${ties} tie decision(s) recorded`);
      return NextResponse.json({ message: `Ranks v${version} approved (frozen). Publish to share results.` });
    }

    /* ============ publish ============ */
    if (kind === "publish") {
      if (!isAdmin) return NextResponse.json({ error: "Only the principal (administrator) can publish final result positions." }, { status: 403 });
      if (String(run[0].status) !== "Approved") return bad(`Only Approved ranks can be published (current: ${String(run[0].status)}).`);
      await q("UPDATE exam_final_position_holders SET status = 'Published', published_at = NOW(), updated_at = NOW() WHERE scheme_id = ? AND version = ?", [schemeId, version]);
      await logEvent(schemeId, "Position ranks published with results", `v${version} · top ${run.length} visible · ${String(run[0].rank_scope)}`);
      return NextResponse.json({ message: `Ranks v${version} published with results — top ${run.length} positions visible.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("exam final position-holders POST failed", err);
    return NextResponse.json({ error: "The ranking could not be computed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* final weighted ranking — SAME math as the final tabulation sheet;
   ranked strictly by weighted %, never raw marks */
async function rankScheme(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, sc: Record<string, unknown>, rules: ReturnType<typeof parseRules>) {
  const calculated = await calculateFinalResults(q, sc);
  const eligible: RankedRow[] = [];
  const excluded: { fullName: string; reason: string }[] = [];
  for (const row of calculated.rows) {
    if (row.finalPercentage === null || (rules.eligibility === "Passing results only" && row.result !== "Pass")) {
      excluded.push({ fullName: row.fullName, reason: row.finalPercentage === null ? row.result : `Failing result (${row.finalPercentage}%)` });
      continue;
    }
    eligible.push({
      studentId: row.studentId, admissionNo: row.admissionNo, fullName: row.fullName, rollNumber: row.rollNumber,
      section: row.section, positionNo: null, finalPercentage: row.finalPercentage, grade: row.grade,
      tieNote: row.countedCount < row.examCount ? `Weighted % on ${row.countedCount}/${row.examCount} components` : "",
      eligible: true, reason: "", examsEntered: row.countedCount, examsTotal: row.examCount,
    });
  }
  /* sort by final weighted % (raw marks are never compared); under
     Section-wise every section ranks independently */
  const groups = new Map<string, RankedRow[]>();
  for (const row of eligible) {
    const key = rules.scope === "Section-wise" ? row.section : "*";
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(row);
  }
  for (const rows of groups.values()) {
    rows.sort((a, b) => b.finalPercentage! - a.finalPercentage! || (a.rollNumber && a.rollNumber < b.rollNumber ? -1 : 1));
    let position = 0;
    let prevPct: number | null = null;
    const tieGroups = new Set<number>();
    rows.forEach((row, i) => {
      if (rules.tie.startsWith("Equal")) {
        if (prevPct !== null && row.finalPercentage === prevPct) {
          row.positionNo = position;
          tieGroups.add(position);
        } else {
          position = i + 1;
          row.positionNo = position;
        }
      } else {
        position = i + 1;
        row.positionNo = position;
        if (prevPct !== null && row.finalPercentage === prevPct) row.tieNote = `Tie broken by roll number (${row.rollNumber || "no roll"})`;
      }
      prevPct = row.finalPercentage;
    });
    if (rules.tie.startsWith("Equal")) {
      for (const row of rows) {
        if (tieGroups.has(row.positionNo!) && !row.tieNote) row.tieNote = "Equal rank (tied weighted %)";
      }
    }
  }
  /* return in RANK order — preview displays this array as-is and
     calculate() saves slice(0, topCount) from it, so roster order here
     would both show rank 4 under rank 5 and save the wrong students. */
  const byRank = (rows: RankedRow[]) => rows.sort((a, b) => (a.positionNo ?? 0) - (b.positionNo ?? 0));
  const ordered: RankedRow[] = [];
  if (rules.scope === "Section-wise") {
    const bySection = new Map<string, RankedRow[]>();
    for (const row of eligible) {
      (bySection.get(row.section) ?? bySection.set(row.section, []).get(row.section)!).push(row);
    }
    for (const rows of bySection.values()) ordered.push(...byRank(rows));
  } else {
    ordered.push(...byRank(eligible));
  }
  return { eligible: ordered, excluded };
}

function mapScheme(s: Record<string, unknown>) {
  return {
    id: Number(s.id),
    schemeNo: String(s.scheme_no || ""),
    name: String(s.name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    campus: String(s.campus || ""),
    status: String(s.status || ""),
    version: Number(s.version) || 1,
  };
}

function lastRules(holderRows: Rows) {
  const rows = holderRows as Rows[number][];
  const first = rows[0];
  if (!first) return null;
  /* Restore the persisted top-N. max(position_no) breaks under Equal rank
     ties (a 3-position run stores 1,2,2), and row count breaks when fewer
     students were eligible than requested — so the value is stored per run. */
  const latest = rows.filter((r) => Number(r.version) === Number(first.version));
  return {
    eligibilityRule: String(first.eligibility_rule),
    tiePolicy: String(first.tie_policy),
    rankScope: String(first.rank_scope || "Class-wide"),
    topCount: Number(first.top_count) || latest.length || 3,
  };
}

function mapHolder(h: Record<string, unknown>) {
  return {
    id: Number(h.id),
    schemeId: Number(h.scheme_id),
    rankScope: String(h.rank_scope || "Class-wide"),
    positionNo: Number(h.position_no),
    studentId: Number(h.student_id),
    admissionNo: String(h.admission_no || ""),
    fullName: String(h.full_name || ""),
    section: String(h.section || ""),
    rollNumber: String(h.roll_number || ""),
    finalPercentage: h.final_percentage === null ? null : Number(h.final_percentage),
    grade: String(h.grade || ""),
    examsEntered: Number(h.exams_entered) || 0,
    examsTotal: Number(h.exams_total) || 0,
    tieNote: String(h.tie_note || ""),
    status: String(h.status || ""),
    version: Number(h.version) || 1,
    eligibilityRule: String(h.eligibility_rule || ""),
    tiePolicy: String(h.tie_policy || ""),
    eligibleCount: Number(h.eligible_count) || 0,
    excludedCount: Number(h.excluded_count) || 0,
    approvedBy: String(h.approved_by || ""),
    approvedAt: h.approved_at ? fmtDateTime(h.approved_at) : "",
    publishedAt: h.published_at ? fmtDateTime(h.published_at) : "",
  };
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
