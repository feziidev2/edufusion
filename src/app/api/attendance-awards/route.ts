import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

type PersonType = "Student" | "Staff";
type Rules = { personType: PersonType; campus: string; session: string; scope: string; month: string; threshold: number; late: "Present" | "Absent"; leave: "Exclude" | "Absent" };
type Person = { id: number; code: string; name: string; roll: string; scope: string; campus: string };
type Mark = { personId: number; date: string; status: string; finalized: number };
type Result = Person & { scheduled: number; present: number; late: number; approvedLeave: number; absent: number; halfDay: number; unmarked: number; percentage: number | null; eligible: boolean; duplicate: boolean };
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

function bounds(month: string) {
  const [year, part] = month.split("-").map(Number);
  return { from: `${month}-01`, to: `${month}-${String(new Date(Date.UTC(year, part, 0)).getUTCDate()).padStart(2, "0")}` };
}

async function options(campus: string) {
  const [sessions, classes, departments, campuses, certificates] = await Promise.all([
    db.query("SELECT name,DATE_FORMAT(start_date,'%Y-%m-%d') AS startDate,DATE_FORMAT(end_date,'%Y-%m-%d') AS endDate,status FROM academic_years ORDER BY status='Active' DESC,start_date DESC,id DESC"),
    db.query(`SELECT DISTINCT roster.name,roster.campus,roster.session FROM (
        SELECT CONCAT(c.name,' - ',sec.name) AS name,COALESCE(sm.campus,'Main Campus') AS campus,
          COALESCE(sm.session_name,(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)) AS session
        FROM sections sec JOIN classes c ON c.id=sec.class_id
        LEFT JOIN section_management sm ON sm.section_id=sec.id
        WHERE sec.status='Active' AND c.status='Active' AND c.archived_at IS NULL
        UNION
        SELECT CONCAT(e.class_name,' - ',e.section_name),COALESCE(e.campus,s.campus,'Main Campus'),e.session_name
        FROM student_enrollments e JOIN students s ON s.admission_no=e.admission_no
        WHERE e.status IN ('Active','Completed') AND (e.status='Completed' OR s.status IN ('Active','On Leave'))
      ) roster ${campus ? "WHERE roster.campus=?" : ""} ORDER BY roster.name`, campus ? [campus] : []),
    db.query(`SELECT DISTINCT COALESCE(d.name,'Unassigned') AS name,s.campus FROM staff s LEFT JOIN departments d ON d.id=s.department_id
      WHERE s.status IN ('Active','Probation','On Leave') ${campus ? "AND s.campus=?" : ""} ORDER BY name`, campus ? [campus] : []),
    db.query("SELECT name FROM campuses WHERE status='Active' ORDER BY name"),
    db.query(`SELECT c.id,c.certificate_no AS certificateNo,c.person_type AS personType,c.person_name AS name,
      c.person_code AS code,c.campus,c.scope_name AS scope,DATE_FORMAT(c.period_start,'%Y-%m-%d') AS month,
      c.attendance_percent AS percentage,DATE_FORMAT(c.issued_at,'%d %b %Y %H:%i') AS issuedAt,
      r.approved_by AS approvedBy,r.review_note AS reviewNote
      FROM attendance_award_certificates c JOIN attendance_award_runs r ON r.id=c.run_id
      ${campus ? "WHERE c.campus=?" : ""} ORDER BY c.id DESC LIMIT 50`, campus ? [campus] : []),
  ]);
  return {
    sessions: sessions[0], classes: classes[0], departments: departments[0],
    campuses: (campuses[0] as { name: string }[]).map((r) => r.name), certificates: certificates[0],
  };
}

function parseRules(value: unknown, selectedCampus: string): Rules | null {
  const body = value as Partial<Rules> | null;
  if (!body || !["Student", "Staff"].includes(body.personType || "") || !monthPattern.test(body.month || "") ||
    typeof body.session !== "string" || !body.session || typeof body.scope !== "string" || !body.scope ||
    typeof body.threshold !== "number" || !Number.isFinite(body.threshold) || body.threshold < 1 || body.threshold > 100 ||
    Number(body.threshold.toFixed(2)) !== body.threshold ||
    !["Present", "Absent"].includes(body.late || "") || !["Exclude", "Absent"].includes(body.leave || "")) return null;
  const campus = typeof body.campus === "string" ? body.campus.trim() : "";
  if (!campus || (selectedCampus && campus !== selectedCampus)) return null;
  return { personType: body.personType as PersonType, campus, session: String(body.session), scope: String(body.scope),
    month: String(body.month), threshold: Number(body.threshold), late: body.late as Rules["late"], leave: body.leave as Rules["leave"] };
}

async function calculate(rules: Rules, database: Pick<typeof db,"query"> = db) {
  const { from, to } = bounds(rules.month);
  const [sessionRows] = await database.query(`SELECT DATE_FORMAT(start_date,'%Y-%m-%d') AS startDate,
    DATE_FORMAT(end_date,'%Y-%m-%d') AS endDate FROM academic_years
    WHERE name=? AND (start_date IS NULL OR start_date<=?) AND (end_date IS NULL OR end_date>=?) LIMIT 1`, [rules.session, to, from]);
  const [year] = sessionRows as { startDate: string | null; endDate: string | null }[];
  if (!year) throw new Error("The selected month is outside the academic session.");
  const firstDay = year.startDate && year.startDate > from ? year.startDate : from;
  const lastDay = year.endDate && year.endDate < to ? year.endDate : to;
  let people: Person[];
  if (rules.personType === "Student") {
    const [rows] = await database.query(`SELECT s.id,s.admission_no AS code,s.full_name AS name,COALESCE(e.roll_number,s.roll_number,'') AS roll,
      CONCAT(COALESCE(e.class_name,s.grade),' - ',COALESCE(e.section_name,s.section)) AS scope,
      COALESCE(e.campus,s.campus,'Main Campus') AS campus
      FROM students s LEFT JOIN student_enrollments e ON e.admission_no=s.admission_no AND e.session_name=?
      WHERE (e.status='Completed' OR (s.status IN ('Active','On Leave') AND (
        e.status='Active' OR (e.id IS NULL
          AND ?=(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)
          AND NOT EXISTS (SELECT 1 FROM student_enrollments history WHERE history.admission_no=s.admission_no)))))
        AND CONCAT(COALESCE(e.class_name,s.grade),' - ',COALESCE(e.section_name,s.section))=?
        AND COALESCE(e.campus,s.campus,'Main Campus')=?
      ORDER BY CAST(roll AS UNSIGNED),s.full_name,s.id`, [rules.session, rules.session, rules.scope, rules.campus]);
    people = rows as Person[];
  } else {
    const [rows] = await database.query(`SELECT s.id,s.employee_id AS code,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
      '' AS roll,COALESCE(d.name,'Unassigned') AS scope,s.campus FROM staff s LEFT JOIN departments d ON d.id=s.department_id
      WHERE s.status IN ('Active','Probation','On Leave') AND s.campus=? AND COALESCE(d.name,'Unassigned')=? ORDER BY s.first_name,s.last_name,s.id`, [rules.campus, rules.scope]);
    people = rows as Person[];
  }
  const [markRows] = await database.query(`SELECT u.person_id AS personId,DATE_FORMAT(u.unit_date,'%Y-%m-%d') AS date,
    COALESCE(r.status,'Unmarked') AS status,COALESCE(r.is_finalized,0) AS finalized
    FROM attendance_units u LEFT JOIN attendance_records r ON r.unit_id=u.id AND r.is_demo=0
    WHERE u.person_type=? AND u.campus=? AND u.unit_date BETWEEN ? AND ? AND u.is_working_day=1 AND u.is_demo=0
      AND ${rules.personType === "Student" ? "CONCAT(u.class_name,' - ',u.section_name)" : "COALESCE(u.department_name,'Unassigned')"}=?
    ORDER BY u.unit_date,u.unit_no,finalized DESC,u.id`, [rules.personType, rules.campus, firstDay, lastDay, rules.scope]);
  const days = [...new Set((markRows as Mark[]).map((row) => row.date))];
  const byPerson = new Map<number, Map<string, Mark>>();
  for (const row of markRows as Mark[]) {
    const marks = byPerson.get(Number(row.personId)) || new Map<string, Mark>();
    // The earliest scheduled unit is the daily register; later lesson periods do not multiply a day.
    if (!marks.has(row.date)) marks.set(row.date, row);
    byPerson.set(Number(row.personId), marks);
  }
  const [certRows] = await database.query(`SELECT person_id AS personId FROM attendance_award_certificates
    WHERE person_type=? AND period_start=? AND period_end=?`, [rules.personType, from, to]);
  const issued = new Set((certRows as { personId: number }[]).map((r) => Number(r.personId)));
  const results: Result[] = people.map((person) => {
    const counts = { present: 0, late: 0, approvedLeave: 0, absent: 0, halfDay: 0, unmarked: 0 };
    for (const date of days) {
      const mark = byPerson.get(Number(person.id))?.get(date);
      const status = mark?.finalized ? mark.status : "Unmarked";
      if (status === "Present" || status === "Field Duty") counts.present++;
      else if (status === "Late") counts.late++;
      else if (status === "Approved Leave") counts.approvedLeave++;
      else if (status === "Half Day") counts.halfDay++;
      else if (status === "Absent") counts.absent++;
      else counts.unmarked++;
    }
    const denominator = days.length - (rules.leave === "Exclude" ? counts.approvedLeave : 0);
    const credited = counts.present + (rules.late === "Present" ? counts.late : 0) + counts.halfDay * 0.5;
    const percentage = denominator > 0 && !counts.unmarked ? Math.round(credited / denominator * 10000) / 100 : null;
    return { ...person, ...counts, scheduled: days.length, percentage,
      eligible: percentage !== null && percentage >= rules.threshold, duplicate: issued.has(Number(person.id)) };
  });
  const fingerprint = createHash("sha256").update(JSON.stringify({ rules, days, results: results.map((row) => ({ ...row, duplicate: undefined })) })).digest("hex");
  return { rules, workingDays: days.length, results, fingerprint };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Attendance awards access denied." }, { status: 403 });
  try { return NextResponse.json(await options(campusFromCookie(request))); }
  catch (error) { console.error("Awards load failed:", error); return NextResponse.json({ error: "Awards data could not be loaded. Apply the attendance awards schema if needed." }, { status: 500 }); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can approve and issue awards." }, { status: 403 });
  const body = await request.json().catch(() => null) as { action?: string; rules?: unknown; fingerprint?: string; note?: string; runId?: number } | null;
  const campus = campusFromCookie(request);
  try {
    if (body?.action === "issue") {
      if (!Number.isSafeInteger(body.runId) || Number(body.runId) < 1)
        return NextResponse.json({ error: "Choose an approved award run." }, { status: 400 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [runs] = await connection.query("SELECT *,DATE_FORMAT(period_start,'%Y-%m') AS month FROM attendance_award_runs WHERE id=? FOR UPDATE", [Number(body.runId)]);
        const run = (runs as Record<string, unknown>[])[0];
        if (!run || (campus && run.campus !== campus)) { await connection.rollback(); return NextResponse.json({ error: "Approved run not found." }, { status: 404 }); }
        const current = await calculate({ personType: run.person_type as PersonType, campus: String(run.campus),
          session: String(run.session_name), scope: String(run.scope_name), month: String(run.month),
          threshold: Number(run.threshold), late: run.late_treatment as Rules["late"], leave: run.leave_treatment as Rules["leave"] }, connection);
        if (current.fingerprint !== run.fingerprint) { await connection.rollback(); return NextResponse.json({ error: "Attendance changed after approval. Recalculate and approve a new run." }, { status: 409 }); }
        const { from, to } = bounds(current.rules.month);
        const qualifiers = current.results.filter((row) => row.eligible);
        let issued = 0;
        for (const row of qualifiers.filter((item) => !item.duplicate)) {
          const certificateNo = `ATT-${String(run.id).padStart(6, "0")}-${String(row.id).padStart(6, "0")}`;
          try {
            await connection.query(`INSERT INTO attendance_award_certificates
              (certificate_no,run_id,person_type,person_id,person_code,person_name,campus,scope_name,period_start,period_end,attendance_percent,issued_by)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [certificateNo, run.id, run.person_type, row.id, row.code, row.name,
              run.campus, run.scope_name, from, to, row.percentage, user.name]);
            issued++;
          } catch (error) {
            if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
          }
          row.duplicate = true;
        }
        await connection.commit();
        return NextResponse.json({ issued, skipped: qualifiers.length - issued, preview: current });
      } catch (error) { await connection.rollback(); throw error; }
      finally { connection.release(); }
    }
    if (body?.action !== "calculate" && body?.action !== "approve")
      return NextResponse.json({ error: "Choose a valid award action." }, { status: 400 });
    const rules = parseRules(body.rules, campus);
    if (!rules) return NextResponse.json({ error: "Choose a valid campus, session, scope, month and rules." }, { status: 400 });
    const preview = await calculate(rules);
    if (body?.action === "calculate") return NextResponse.json(preview);
    if (typeof body.note !== "string" || !body.note.trim() || body.note.trim().length > 1000)
      return NextResponse.json({ error: "Enter a reviewer note of up to 1,000 characters." }, { status: 400 });
    if (body.fingerprint !== preview.fingerprint)
      return NextResponse.json({ error: "Attendance changed. Calculate again before approval." }, { status: 409 });
    if (!preview.results.some((row) => row.eligible && !row.duplicate))
      return NextResponse.json({ error: "There are no new qualifying awards to approve." }, { status: 409 });
    const { from, to } = bounds(rules.month);
    const [insert] = await db.query(`INSERT INTO attendance_award_runs
      (person_type,campus,session_name,scope_name,period_start,period_end,threshold,late_treatment,leave_treatment,review_note,results_json,fingerprint,approved_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [rules.personType, rules.campus, rules.session, rules.scope, from, to,
      rules.threshold, rules.late, rules.leave, body.note.trim(), JSON.stringify(preview.results), preview.fingerprint, user.name]);
    return NextResponse.json({ runId: (insert as { insertId: number }).insertId, approvedBy: user.name });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The selected month")) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Attendance award action failed:", error);
    return NextResponse.json({ error: "Attendance award action failed." }, { status: 500 });
  }
}
