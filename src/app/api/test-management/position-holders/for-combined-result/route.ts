import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { combineRecordedTests, combinedRules } from "@/lib/combined-test-result";
import { assignPositions, combinedPositionEligibility, defaultCombinedPositionRules, positionTiePolicies } from "@/lib/test-position-rules";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
type Rules = { eligibilityRule: string; tiePolicy: string; topCount: number };
type RankedRow = {
  positionNo: number; studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  combinedPercentage: number; grade: string; result: string; tieNote: string; eligible: true; reason: string;
  testsEntered: number; testsTotal: number;
};

const rankableStatuses = ["Approved", "Published"];
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const unavailable = () => NextResponse.json({ error: "That scheme is unavailable for ranking in this campus." }, { status: 404 });
const conflict = (error: string) => NextResponse.json({ error }, { status: 409 });

function parseRules(raw: Partial<Rules> | undefined): Rules | null {
  const values = { ...defaultCombinedPositionRules, ...raw };
  const topCount = Number(values.topCount);
  if (!Number.isInteger(topCount) || topCount < 1 || topCount > 10) return null;
  if (!(combinedPositionEligibility as readonly string[]).includes(values.eligibilityRule)
    || !(positionTiePolicies as readonly string[]).includes(values.tiePolicy)) return null;
  return { ...values, topCount };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const schemeId = Number(new URL(request.url).searchParams.get("schemeId"));
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    if (schemeId) {
      const [scheme] = await query("SELECT * FROM combined_result_schemes WHERE id = ? AND status IN (?)", [schemeId, rankableStatuses]);
      if (!scheme || (campus && scheme.campus !== campus)) return unavailable();
      if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
      const [holders, events, [calculation], basis] = await Promise.all([
        query("SELECT * FROM combined_position_holders WHERE scheme_id = ? ORDER BY version DESC, position_no, id", [schemeId]),
        query("SELECT event, actor, note, created_at FROM combined_position_events WHERE scheme_id = ? AND event LIKE 'Position%' ORDER BY id DESC LIMIT 50", [schemeId]),
        query("SELECT note FROM combined_position_events WHERE scheme_id = ? AND event = 'Position ranks calculated' ORDER BY id DESC LIMIT 1", [schemeId]),
        schemeBasis(query, schemeId),
      ]);
      const latest = holders[0];
      const recordedLimit = Number(String(calculation?.note ?? "").match(/ · rank limit (\d+)$/)?.[1]);
      return NextResponse.json({
        scheme: mapScheme(scheme), holders: holders.map(mapHolder),
        basis: { rules: combinedRules(basis.rawRules), tests: basis.tests.map((test) => ({ id: Number(test.test_id), name: String(test.test_name), weight: Number(test.weight) })), scale: basis.scale },
        rules: latest ? {
          eligibilityRule: String(latest.eligibility_rule), tiePolicy: String(latest.tie_policy),
          topCount: recordedLimit || Math.min(10, Math.max(...holders.filter((holder) => holder.version === latest.version).map((holder) => Number(holder.position_no)))),
        } : null,
        events: events.map((event) => ({ event: String(event.event), actor: String(event.actor), note: String(event.note || ""), createdAt: fmtDateTime(event.created_at) })),
        userRole: user.role,
      });
    }

    const scope = `${isAdmin ? "" : " AND t.created_by_id = ?"}${campus ? " AND t.campus = ?" : ""}`;
    const params = [...(isAdmin ? [] : [user.id]), ...(campus ? [campus] : [])];
    const [schemes, holders, [count]] = await Promise.all([
      query(`SELECT t.* FROM combined_result_schemes t WHERE t.status IN (?)${scope} ORDER BY t.updated_at DESC, t.id DESC LIMIT 200`, [rankableStatuses, ...params]),
      query(`SELECT h.* FROM combined_position_holders h JOIN combined_result_schemes t ON t.id = h.scheme_id WHERE 1=1${scope} ORDER BY h.id DESC`, params),
      query(`SELECT COUNT(*) AS total FROM combined_result_schemes t WHERE t.status IN (?)${scope}`, [rankableStatuses, ...params]),
    ]);
    const grouped = new Map<string, { first: Row; positions: number }>();
    for (const holder of holders) {
      const key = `${holder.scheme_id}|${holder.version}`;
      const group = grouped.get(key);
      if (group) group.positions += 1;
      else grouped.set(key, { first: holder, positions: 1 });
    }
    const runs = [...grouped.values()].map(({ first, positions }) => ({
      schemeId: Number(first.scheme_id), schemeName: String(first.scheme_name), className: String(first.class_name), term: String(first.term),
      version: Number(first.version), status: String(first.status), positions, excludedCount: Number(first.excluded_count),
      eligibleCount: Number(first.eligible_count), approvedBy: String(first.approved_by || ""), approvedAt: fmtDateTime(first.approved_at),
      publishedAt: fmtDateTime(first.published_at), createdBy: String(first.created_by || ""),
    }));
    return NextResponse.json({
      schemes: schemes.map(mapScheme), runs,
      summary: { drafts: runs.filter((run) => run.status === "Draft").length, approved: runs.filter((run) => run.status === "Approved").length,
        published: runs.filter((run) => run.status === "Published").length, schemes: Number(count.total) },
      userRole: user.role,
    });
  } catch (error) {
    console.error("Combined position holders GET failed", error);
    return NextResponse.json({ error: "Ranking data could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  const body = await request.json().catch(() => null);
  const kind: unknown = body?.kind;
  if (kind !== "preview" && kind !== "calculate" && kind !== "approve" && kind !== "publish") return bad("Choose a ranking action.");
  const isAdmin = user.role === "admin";
  if ((kind === "approve" || kind === "publish") && !isAdmin) return forbidden("Only an administrator can approve or publish positions.");
  const schemeId = Number(body.schemeId);
  if (!Number.isSafeInteger(schemeId) || schemeId < 1) return bad("Select a scheme.");
  const rules = parseRules(body.rules);
  if ((kind === "preview" || kind === "calculate") && !rules) return bad("Choose valid ranking rules and a whole rank limit from 1 to 10.");
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";

  const lookupScheme = async (select: Query, lock: boolean) => {
    const [scheme] = await select(`SELECT * FROM combined_result_schemes WHERE id = ? AND status IN (?)${lock ? " FOR UPDATE" : ""}`, [schemeId, rankableStatuses]);
    return scheme && (!campus || scheme.campus === campus) ? scheme : null;
  };

  try {
    if (kind === "preview" && rules) {
      const scheme = await lookupScheme(query, false);
      if (!scheme) return unavailable();
      if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
      return NextResponse.json({ preview: await rankScheme(query, scheme, rules) });
    }

    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
    try {
      await connection.beginTransaction();
      const scheme = await lookupScheme(select, true);
      if (!scheme) return unavailable();
      if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
      const [latest] = await select("SELECT id, version, status FROM combined_position_holders WHERE scheme_id = ? ORDER BY version DESC, position_no, id LIMIT 1 FOR UPDATE", [schemeId]);
      let version = Number(latest?.version || 1);
      let event: string;
      let note: string;
      let message: string;

      if (kind === "calculate" && rules) {
        if (latest?.status === "Approved") return conflict(`Publish approved version ${version} before calculating another run.`);
        const ranked = await rankScheme(select, scheme, rules);
        if (!ranked.eligibleCount) return bad("No students are eligible under these rules.");
        const holders = ranked.eligible.filter((row) => row.positionNo <= rules.topCount);
        if (latest?.status === "Published") version += 1;
        if (latest?.status === "Draft") {
          await connection.query("DELETE FROM combined_position_holders WHERE scheme_id = ? AND version = ? AND status = 'Draft'", [schemeId, version]);
        }
        const rows = holders.map((holder) => [
          schemeId, scheme.scheme_no, scheme.name, scheme.class_name, scheme.term, scheme.campus, scheme.version, holder.positionNo,
          holder.studentId, holder.admissionNo, holder.fullName, holder.section, holder.rollNumber, holder.combinedPercentage, holder.grade,
          holder.testsEntered, holder.testsTotal, holder.tieNote, "Draft", version, rules.eligibilityRule, rules.tiePolicy,
          ranked.eligibleCount, ranked.excludedCount, actor, user.id,
        ]);
        await connection.query(
          `INSERT INTO combined_position_holders (scheme_id, scheme_no, scheme_name, class_name, term, campus, scheme_version, position_no,
            student_id, admission_no, full_name, section, roll_number, combined_percentage, grade, tests_entered, tests_total, tie_note,
            status, version, eligibility_rule, tie_policy, eligible_count, excluded_count, created_by, created_by_id) VALUES ?`, [rows],
        );
        event = "Position ranks calculated";
        note = `v${version} · ${holders.length}/${ranked.eligibleCount} ranked by weighted percentage · ${rules.eligibilityRule} · ${rules.tiePolicy} · rank limit ${rules.topCount}`;
        message = `Draft v${version} saved for ${holders.length} student${holders.length === 1 ? "" : "s"}.`;
      } else {
        if (!latest) return bad("Calculate ranks before reviewing a run.");
        if (body.expectedRunId !== undefined && Number(body.expectedRunId) !== Number(latest.id)) {
          return conflict("The saved run has changed. Refresh and review the latest ranks.");
        }
        if (kind === "approve") {
          if (latest.status !== "Draft") return conflict("Only a draft run can be approved.");
          await connection.query("UPDATE combined_position_holders SET status = 'Approved', approved_by = ?, approved_at = ?, updated_at = NOW() WHERE scheme_id = ? AND version = ?",
            [actor, schoolClock.format(new Date()), schemeId, version]);
          event = "Position ranks approved";
          note = `v${version} approved and frozen`;
          message = `Version ${version} approved. It is ready to publish.`;
        } else {
          if (latest.status !== "Approved") return conflict("Only an approved run can be published.");
          await connection.query("UPDATE combined_position_holders SET status = 'Published', published_at = ?, updated_at = NOW() WHERE scheme_id = ? AND version = ?",
            [schoolClock.format(new Date()), schemeId, version]);
          event = "Position ranks published with results";
          note = `v${version} published`;
          message = `Version ${version} published. Its position board is ready to print.`;
        }
      }
      await connection.query("INSERT INTO combined_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)", [schemeId, event, actor, note]);
      await connection.commit();
      return NextResponse.json({ message, version });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch (error) {
        connection.destroy();
        console.error("Combined position holders connection cleanup failed", error);
      }
    }
  } catch (error) {
    console.error("Combined position holders POST failed", error);
    return NextResponse.json({ error: "The ranking action could not be completed." }, { status: 500 });
  }
}

async function schemeBasis(select: Query, schemeId: number) {
  const [tests, [rawRules]] = await Promise.all([
    select(`SELECT st.test_id, st.test_name, st.weight, t.max_marks
      FROM combined_result_scheme_tests st LEFT JOIN tests t ON t.id = st.test_id
      WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`, [schemeId]),
    select("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [schemeId]),
  ]);
  const scaleId = Number(rawRules?.combined_scale_id || 0);
  const [scale] = scaleId ? await select("SELECT name, version FROM grading_scales WHERE id = ?", [scaleId]) : [];
  return { tests, rawRules, scaleId, scale: scale ? `${scale.name} ${scale.version}` : "" };
}

async function rankScheme(select: Query, scheme: Row, rules: Rules) {
  const schemeId = Number(scheme.id);
  const campus = String(scheme.campus || "");
  const [roster, basis] = await Promise.all([
    select(`SELECT id, admission_no, full_name, roll_number, section FROM students
      WHERE status = 'Active' AND grade = ? AND (? = '' OR campus = ?) ORDER BY full_name, id`, [scheme.class_name, campus, campus]),
    schemeBasis(select, schemeId),
  ]);
  const [marks, bands] = await Promise.all([
    roster.length && basis.tests.length ? select(`SELECT tm.test_id, tm.student_id, tm.obtained, tm.entry_status
      FROM test_marks tm JOIN combined_result_scheme_tests st ON st.test_id = tm.test_id AND st.scheme_id = ?
      WHERE tm.student_id IN (?)`, [schemeId, roster.map((student) => Number(student.id))]) : [],
    basis.scaleId ? select("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [basis.scaleId]) : [],
  ]);
  const marksByStudent = new Map<number, Row[]>();
  for (const mark of marks) {
    const id = Number(mark.student_id);
    const studentMarks = marksByStudent.get(id);
    if (studentMarks) studentMarks.push(mark);
    else marksByStudent.set(id, [mark]);
  }

  const eligible: RankedRow[] = [];
  const excluded: { studentId: number; fullName: string; reason: string }[] = [];
  for (const student of roster) {
    const studentId = Number(student.id);
    const fullName = String(student.full_name || "");
    const result = combineRecordedTests(basis.tests, marksByStudent.get(studentId) ?? [], studentId, basis.rawRules);
    const percentage = result.percentage;
    if (percentage === null) {
      excluded.push({ studentId, fullName, reason: result.status });
      continue;
    }
    const band = bands.find((item) => percentage >= Number(item.min_pct) && percentage <= Number(item.max_pct));
    if (rules.eligibilityRule === combinedPositionEligibility[1] && Number(band?.is_pass) !== 1) {
      excluded.push({ studentId, fullName, reason: band ? `Below passing grade (${percentage}%)` : "No grading band for this result" });
      continue;
    }
    const testsEntered = result.detail.filter((test) => test.status === "Entered" && test.obtained !== null).length;
    const testsContributing = result.detail.filter((test) => test.pct !== null).length;
    const partial = testsContributing < result.detail.length;
    eligible.push({
      studentId, fullName, admissionNo: String(student.admission_no || ""), rollNumber: String(student.roll_number || "").trim(),
      section: String(student.section || ""), combinedPercentage: percentage, grade: String(band?.grade || "—"),
      positionNo: 0, result: partial ? "Computed (redistributed)" : "Computed", eligible: true, reason: "",
      tieNote: partial ? `Weighted % uses ${testsContributing} of ${result.detail.length} tests` : "", testsEntered, testsTotal: result.detail.length,
    });
  }
  assignPositions(eligible, (row) => row.combinedPercentage, rules.tiePolicy, "tied weighted scores");
  return { eligible, excluded, eligibleCount: eligible.length, excludedCount: excluded.length, topCount: rules.topCount,
    holdersCount: eligible.filter((row) => row.positionNo <= rules.topCount).length };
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
    approvedBy: String(s.approved_by || ""),
  };
}

function mapHolder(h: Record<string, unknown>) {
  return {
    id: Number(h.id),
    schemeId: Number(h.scheme_id),
    schemeVersion: Number(h.scheme_version) || 1,
    positionNo: h.position_no === null ? null : Number(h.position_no),
    studentId: Number(h.student_id),
    admissionNo: String(h.admission_no || ""),
    fullName: String(h.full_name || ""),
    section: String(h.section || ""),
    rollNumber: String(h.roll_number || ""),
    combinedPercentage: h.combined_percentage === null ? null : Number(h.combined_percentage),
    grade: String(h.grade || ""),
    testsEntered: Number(h.tests_entered) || 0,
    testsTotal: Number(h.tests_total) || 0,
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

const schoolClock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit" });

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
