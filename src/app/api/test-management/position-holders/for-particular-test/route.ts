import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { markPercentage } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";
import { assignPositions, defaultPositionRules, positionRules } from "@/lib/test-position-rules";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
type Rules = { eligibilityRule: string; tiePolicy: string; specialTreatment: string; topCount: number };
type RankedRow = {
  positionNo: number; studentId: number; admissionNo: string; fullName: string; rollNumber: string;
  section: string; obtained: number; percentage: number | null; tieNote: string; eligible: true; reason: string;
};

const rankableStatuses = ["Approved", "Published", "Locked"];
const rollOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const unavailable = () => NextResponse.json({ error: "That test is unavailable for ranking in this campus." }, { status: 404 });
const conflict = (error: string) => NextResponse.json({ error }, { status: 409 });

function parseRules(raw: Partial<Rules> | undefined): Rules | null {
  const values = { ...defaultPositionRules, ...raw };
  const topCount = Number(values.topCount);
  if (!Number.isInteger(topCount) || topCount < 1 || topCount > 10) return null;
  for (const key of ["eligibilityRule", "tiePolicy", "specialTreatment"] as const) {
    if (!(positionRules[key] as readonly string[]).includes(values[key])) return null;
  }
  return { ...values, topCount };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const testId = Number(new URL(request.url).searchParams.get("testId"));
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    if (testId) {
      const [test] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0 AND status IN (?)", [testId, rankableStatuses]);
      if (!test || (campus && test.campus !== campus)) return unavailable();
      if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
      const [holders, events, [calculation]] = await Promise.all([
        query("SELECT * FROM test_position_holders WHERE test_id = ? ORDER BY version DESC, position_no, id", [testId]),
        query("SELECT event, actor, note, created_at FROM test_events WHERE test_id = ? AND event LIKE 'Position%' ORDER BY id DESC LIMIT 50", [testId]),
        query("SELECT note FROM test_events WHERE test_id = ? AND event = 'Position ranks calculated' ORDER BY id DESC LIMIT 1", [testId]),
      ]);
      const latest = holders[0];
      const recordedLimit = Number(String(calculation?.note ?? "").match(/ · rank limit (\d+)$/)?.[1]);
      return NextResponse.json({
        test: mapTest(test), holders: holders.map(mapHolder),
        rules: latest ? {
          eligibilityRule: String(latest.eligibility_rule), tiePolicy: String(latest.tie_policy), specialTreatment: String(latest.special_rule),
          topCount: recordedLimit || Math.min(10, Math.max(...holders.filter((holder) => holder.version === latest.version).map((holder) => Number(holder.position_no)))),
        } : null,
        events: events.map((event) => ({ event: String(event.event), actor: String(event.actor), note: String(event.note || ""), createdAt: fmtDateTime(event.created_at) })),
        userRole: user.role,
      });
    }

    const scope = `${isAdmin ? "" : " AND t.created_by_id = ?"}${campus ? " AND t.campus = ?" : ""}`;
    const params = [...(isAdmin ? [] : [user.id]), ...(campus ? [campus] : [])];
    const [tests, holders, [count]] = await Promise.all([
      query(`SELECT t.* FROM tests t WHERE t.is_archived = 0 AND t.status IN (?)${scope} ORDER BY t.assessment_date DESC, t.id DESC LIMIT 200`, [rankableStatuses, ...params]),
      query(`SELECT h.* FROM test_position_holders h JOIN tests t ON t.id = h.test_id WHERE 1=1${scope} ORDER BY h.id DESC`, params),
      query(`SELECT COUNT(*) AS total FROM tests t WHERE t.is_archived = 0 AND t.status IN (?)${scope}`, [rankableStatuses, ...params]),
    ]);
    const grouped = new Map<string, { first: Row; positions: number }>();
    for (const holder of holders) {
      const key = `${holder.test_id}|${holder.version}`;
      const group = grouped.get(key);
      if (group) group.positions += 1;
      else grouped.set(key, { first: holder, positions: 1 });
    }
    const runs = [...grouped.values()].map(({ first, positions }) => ({
      testId: Number(first.test_id), testName: String(first.test_name), className: String(first.class_name), subjectName: String(first.subject_name),
      version: Number(first.version), status: String(first.status), positions, excludedCount: Number(first.excluded_count),
      eligibleCount: Number(first.eligible_count), approvedBy: String(first.approved_by || ""), approvedAt: fmtDateTime(first.approved_at),
      publishedAt: fmtDateTime(first.published_at), createdBy: String(first.created_by || ""),
    }));
    return NextResponse.json({
      tests: tests.map(mapTest), runs,
      summary: { drafts: runs.filter((run) => run.status === "Draft").length, approved: runs.filter((run) => run.status === "Approved").length,
        published: runs.filter((run) => run.status === "Published").length, tests: Number(count.total) },
      userRole: user.role,
    });
  } catch (error) {
    console.error("Position holders GET failed", error);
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
  const testId = Number(body.testId);
  if (!Number.isSafeInteger(testId) || testId < 1) return bad("Select a test.");
  const rules = parseRules(body.rules);
  if ((kind === "preview" || kind === "calculate") && !rules) return bad("Choose valid ranking rules and a whole rank limit from 1 to 10.");
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";

  const lookupTest = async (select: Query, lock: boolean) => {
    const [test] = await select(`SELECT * FROM tests WHERE id = ? AND is_archived = 0 AND status IN (?)${lock ? " FOR UPDATE" : ""}`, [testId, rankableStatuses]);
    return test && (!campus || test.campus === campus) ? test : null;
  };

  try {
    if (kind === "preview" && rules) {
      const test = await lookupTest(query, false);
      if (!test) return unavailable();
      if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
      return NextResponse.json({ preview: await rankTest(query, test, rules) });
    }

    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
    try {
      await connection.beginTransaction();
      const test = await lookupTest(select, true);
      if (!test) return unavailable();
      if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
      const [latest] = await select("SELECT id, version, status FROM test_position_holders WHERE test_id = ? ORDER BY version DESC, position_no, id LIMIT 1 FOR UPDATE", [testId]);
      let version = Number(latest?.version || 1);
      let event: string;
      let note: string;
      let message: string;

      if (kind === "calculate" && rules) {
        if (latest?.status === "Approved") return conflict(`Publish approved version ${version} before calculating another run.`);
        const ranked = await rankTest(select, test, rules);
        if (!ranked.eligibleCount) return bad("No students are eligible under these rules.");
        const holders = ranked.eligible.filter((row) => row.positionNo <= rules.topCount);
        if (latest?.status === "Published") version += 1;
        if (latest?.status === "Draft") {
          await connection.query("DELETE FROM test_position_holders WHERE test_id = ? AND version = ? AND status = 'Draft'", [testId, version]);
        }
        const rows = holders.map((holder) => [
          testId, test.name, test.class_name, test.subject_name, test.max_marks, test.pass_marks, holder.positionNo, holder.studentId,
          holder.admissionNo, holder.fullName, holder.section, holder.rollNumber, holder.obtained, holder.percentage, holder.tieNote,
          "Draft", version, rules.eligibilityRule, rules.tiePolicy, rules.specialTreatment, ranked.eligibleCount, ranked.excludedCount, actor, user.id,
        ]);
        await connection.query(
          `INSERT INTO test_position_holders (test_id, test_name, class_name, subject_name, max_marks, pass_marks, position_no, student_id,
            admission_no, full_name, section, roll_number, obtained, percentage, tie_note, status, version, eligibility_rule, tie_policy,
            special_rule, eligible_count, excluded_count, created_by, created_by_id) VALUES ?`, [rows],
        );
        event = "Position ranks calculated";
        note = `v${version} · ${holders.length}/${ranked.eligibleCount} ranked · ${rules.eligibilityRule} · ${rules.tiePolicy} · ${rules.specialTreatment} · rank limit ${rules.topCount}`;
        message = `Draft v${version} saved for ${holders.length} student${holders.length === 1 ? "" : "s"}.`;
      } else {
        if (!latest) return bad("Calculate ranks before reviewing a run.");
        if (body.expectedRunId !== undefined && Number(body.expectedRunId) !== Number(latest.id)) {
          return conflict("The saved run has changed. Refresh and review the latest ranks.");
        }
        if (kind === "approve") {
          if (latest.status !== "Draft") return conflict("Only a draft run can be approved.");
          await connection.query("UPDATE test_position_holders SET status = 'Approved', approved_by = ?, approved_at = ?, updated_at = NOW() WHERE test_id = ? AND version = ?",
            [actor, schoolClock.format(new Date()), testId, version]);
          event = "Position ranks approved";
          note = `v${version} approved and frozen`;
          message = `Version ${version} approved. It is ready to publish.`;
        } else {
          if (latest.status !== "Approved") return conflict("Only an approved run can be published.");
          await connection.query("UPDATE test_position_holders SET status = 'Published', published_at = ?, updated_at = NOW() WHERE test_id = ? AND version = ?",
            [schoolClock.format(new Date()), testId, version]);
          event = "Position ranks published with results";
          note = `v${version} published`;
          message = `Version ${version} published. Its position board is ready to print.`;
        }
      }
      await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)", [testId, event, actor, note]);
      await connection.commit();
      return NextResponse.json({ message, version });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch (error) {
        connection.destroy();
        console.error("Position holders connection cleanup failed", error);
      }
    }
  } catch (error) {
    console.error("Position holders POST failed", error);
    return NextResponse.json({ error: "The ranking action could not be completed." }, { status: 500 });
  }
}

async function rankTest(select: Query, test: Row, rules: Rules) {
  const sections = String(test.section_names || "").split(",").map((section) => section.trim()).filter(Boolean);
  const campus = String(test.campus || "");
  const [roster, marks] = await Promise.all([
    sections.length ? select(`SELECT id, admission_no, full_name, roll_number, section FROM students
      WHERE status = 'Active' AND grade = ? AND section IN (?) AND (? = '' OR campus = ?)`, [test.class_name, sections, campus, campus]) : [],
    select("SELECT student_id, obtained, entry_status FROM test_marks WHERE test_id = ?", [test.id]),
  ]);
  const byStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
  const eligible: RankedRow[] = [];
  const excluded: { studentId: number; fullName: string; reason: string; shownLast: boolean }[] = [];
  const maximum = Number(test.max_marks);
  for (const student of roster) {
    const studentId = Number(student.id);
    const mark = byStudent.get(studentId);
    const obtained = mark?.obtained == null ? null : Number(mark.obtained);
    const status = specialMarkStatuses.find((value) => value === mark?.entry_status);
    const fullName = String(student.full_name || "");
    const shownLast = status === "Absent" && rules.specialTreatment === positionRules.specialTreatment[1];
    if (status || obtained === null || (rules.eligibilityRule === positionRules.eligibilityRule[1] && obtained < Number(test.pass_marks))) {
      const reason = shownLast ? "Absent · shown last without a rank" : status ?? (obtained === null ? "Not Entered" : "Below pass marks");
      excluded.push({ studentId, fullName, reason, shownLast });
      continue;
    }
    eligible.push({
      studentId, fullName, admissionNo: String(student.admission_no || ""), rollNumber: String(student.roll_number || "").trim(),
      section: String(student.section || ""), obtained, percentage: maximum > 0 ? markPercentage(obtained, maximum) : null,
      positionNo: 0, tieNote: "", eligible: true, reason: "",
    });
  }
  assignPositions(eligible, (row) => row.obtained, rules.tiePolicy, "tied marks");
  excluded.sort((a, b) => Number(a.shownLast) - Number(b.shownLast) || rollOrder.compare(a.fullName, b.fullName) || a.studentId - b.studentId);
  return { eligible, excluded, eligibleCount: eligible.length, excludedCount: excluded.length, topCount: rules.topCount,
    holdersCount: eligible.filter((row) => row.positionNo <= rules.topCount).length };
}

function mapTest(test: Row) {
  return {
    id: Number(test.id), testNo: String(test.test_no || ""), name: String(test.name || ""),
    className: String(test.class_name || ""), sectionNames: String(test.section_names || ""), subjectName: String(test.subject_name || ""),
    maxMarks: Number(test.max_marks || 0), passMarks: Number(test.pass_marks || 0), assessmentDate: fmtDateTime(test.assessment_date).slice(0, 10),
    status: String(test.status || ""),
  };
}

function mapHolder(holder: Row) {
  return {
    id: Number(holder.id), testId: Number(holder.test_id), positionNo: Number(holder.position_no), studentId: Number(holder.student_id),
    admissionNo: String(holder.admission_no || ""), fullName: String(holder.full_name || ""), section: String(holder.section || ""),
    rollNumber: String(holder.roll_number || ""), obtained: holder.obtained == null ? null : Number(holder.obtained),
    maxMarks: Number(holder.max_marks || 0), percentage: holder.percentage == null ? null : Number(holder.percentage),
    tieNote: String(holder.tie_note || ""), status: String(holder.status || ""), version: Number(holder.version || 1),
    eligibilityRule: String(holder.eligibility_rule || ""), tiePolicy: String(holder.tie_policy || ""), specialRule: String(holder.special_rule || ""),
    eligibleCount: Number(holder.eligible_count || 0), excludedCount: Number(holder.excluded_count || 0),
    approvedBy: String(holder.approved_by || ""), approvedAt: fmtDateTime(holder.approved_at), publishedAt: fmtDateTime(holder.published_at),
  };
}

const schoolClock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit" });

function fmtDateTime(value: unknown) {
  if (!value) return "";
  if (!(value instanceof Date)) return String(value).slice(0, 19);
  const part = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${part(value.getMonth() + 1)}-${part(value.getDate())} ${part(value.getHours())}:${part(value.getMinutes())}:${part(value.getSeconds())}`;
}
