import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import type { SessionUser } from "@/lib/session";
import { validateManualEntry } from "@/lib/student-manual-attendance";

const statuses = ["Present", "Absent", "Late", "Approved Leave", "Half Day", "Unmarked"] as const;
type Status = (typeof statuses)[number];
type Section = { id: number; className: string; sectionName: string; campus: string; sessionName: string; teacherId: number | null; teacherName: string | null; students: number };
type Student = { personId: number; id: string; name: string; roll: string; status: Status; reason: string; locked: number; source: string; sourceDetail: string; recordRevision: string | null; checkInAt: string; checkOutAt: string; breakTime: string; breakMinutes: number; lateMinutes: number; workedMinutes: number; manualMarkDeleted: number };
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const sessionLabels: Record<string, number> = { Morning: 1, "Period 1": 2, "Period 2": 3 };
const latestManualEntryJoin = `LEFT JOIN student_attendance_manual_entries me ON me.id=(
  SELECT MAX(entry.id) FROM student_attendance_manual_entries entry WHERE entry.record_id=ar.id
)`;
const recordRevision = "CONCAT(ar.id, ':', UNIX_TIMESTAMP(ar.updated_at), ':', COALESCE(me.id, 0), ':', ar.status)";
const sectionQuery = `SELECT sec.id,c.name AS className,sec.name AS sectionName,
  COALESCE(sm.campus,'Main Campus') AS campus,
  COALESCE(sm.session_name,(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)) AS sessionName,
  sm.teacher_staff_id AS teacherId,
  NULLIF(TRIM(CONCAT(COALESCE(t.first_name,''),' ',COALESCE(t.last_name,''))),'') AS teacherName,
  (SELECT COUNT(*) FROM students st JOIN student_enrollments e ON e.admission_no=st.admission_no
    WHERE e.session_name=COALESCE(sm.session_name,(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1))
      AND e.status IN ('Active','Completed') AND st.status IN ('Active','On Leave') AND e.class_name=c.name
      AND e.section_name=sec.name AND COALESCE(e.campus,st.campus,'Main Campus')=COALESCE(sm.campus,'Main Campus')) AS students
  FROM sections sec JOIN classes c ON c.id=sec.class_id
  LEFT JOIN section_management sm ON sm.section_id=sec.id
  LEFT JOIN staff t ON t.id=sm.teacher_staff_id
  WHERE sec.status='Active' AND c.status='Active' AND c.archived_at IS NULL`;

async function sectionFor(id: number, campus: string): Promise<Section | null> {
  const [rows] = await db.query(`${sectionQuery} AND sec.id=?`, [id]);
  const section = (rows as Section[])[0];
  return section && (!campus || section.campus === campus) ? section : null;
}

async function staffSections(user: SessionUser): Promise<number[]> {
  if (user.role === "admin") return [];
  if (user.role !== "staff") return [];
  const [rows] = await db.query(`SELECT sec.id FROM sections sec
    LEFT JOIN section_management sm ON sm.section_id=sec.id
    JOIN staff st ON st.id=sm.teacher_staff_id OR st.id IN (
      SELECT a.staff_id FROM staff_teaching_assignments a JOIN classes c ON c.name=a.class_name
      WHERE a.active=1 AND c.id=sec.class_id AND (a.section_name IS NULL OR a.section_name=sec.name))
    WHERE st.email=? AND st.status NOT IN ('Resigned','Terminated')`, [user.email]);
  return (rows as { id: number }[]).map((row) => Number(row.id));
}

async function rosterFor(section: Section, date: string, session: string): Promise<Student[]> {
  const [rows] = await db.query(`SELECT st.id AS personId,st.admission_no AS id,st.full_name AS name,
    COALESCE(e.roll_number,'') AS roll,COALESCE(ar.status,'Unmarked') AS status,
    COALESCE(ar.remark,'') AS reason,COALESCE(ar.is_finalized,0) AS locked,
    IF(ar.status='Unmarked','',COALESCE(ar.source,'')) AS source,
    COALESCE(ar.source_detail,'') AS sourceDetail,${recordRevision} AS recordRevision,
    IF(ar.status='Unmarked' AND me.status='Unmarked',1,0) AS manualMarkDeleted,
    COALESCE(DATE_FORMAT(me.check_in_at,'%Y-%m-%dT%H:%i'),IF(me.check_in IS NULL,NULL,CONCAT(?, 'T',TIME_FORMAT(me.check_in,'%H:%i'))),
      DATE_FORMAT(punches.check_in,'%Y-%m-%dT%H:%i'),'') AS checkInAt,
    COALESCE(DATE_FORMAT(me.check_out_at,'%Y-%m-%dT%H:%i'),IF(me.check_out IS NULL,NULL,CONCAT(?, 'T',TIME_FORMAT(me.check_out,'%H:%i'))),
      DATE_FORMAT(punches.check_out,'%Y-%m-%dT%H:%i'),'') AS checkOutAt,
    COALESCE(TIME_FORMAT(me.break_time,'%H:%i'),'') AS breakTime,
    COALESCE(me.break_minutes,0) AS breakMinutes,
    COALESCE(ar.late_minutes,0) AS lateMinutes,COALESCE(ar.worked_minutes,0) AS workedMinutes
    FROM students st
    LEFT JOIN student_enrollments e ON e.admission_no=st.admission_no AND e.session_name=? AND e.status IN ('Active','Completed')
    LEFT JOIN attendance_units au ON au.person_type='Student' AND au.person_id=st.id
      AND au.unit_date=? AND au.unit_no=? AND au.campus=? AND au.class_name=? AND au.section_name=?
    LEFT JOIN attendance_records ar ON ar.unit_id=au.id
    ${latestManualEntryJoin}
    LEFT JOIN (SELECT matched_unit_id,
      MIN(CASE WHEN direction='In' THEN punch_at END) AS check_in,
      MAX(CASE WHEN direction='Out' THEN punch_at END) AS check_out
      FROM attendance_punches WHERE person_type='Student' AND quality='Accepted' AND matched_unit_id IS NOT NULL
      GROUP BY matched_unit_id) punches ON punches.matched_unit_id=au.id
    WHERE st.status IN ('Active','On Leave')
      AND COALESCE(e.campus,st.campus,'Main Campus')=?
      AND COALESCE(e.class_name,st.grade)=? AND COALESCE(e.section_name,st.section)=?
      AND (e.id IS NOT NULL OR NOT EXISTS
        (SELECT 1 FROM student_enrollments any_e WHERE any_e.admission_no=st.admission_no))
    ORDER BY CASE WHEN e.roll_number REGEXP '^[0-9]+$' THEN CAST(e.roll_number AS UNSIGNED) END,
      e.roll_number,st.full_name,st.id`,
    [date, date, section.sessionName, date, sessionLabels[session], section.campus, section.className, section.sectionName,
      section.campus, section.className, section.sectionName]);
  return (rows as Student[]).map((row) => ({ ...row, personId: Number(row.personId), roll: String(row.roll || ""),
    locked: Number(row.locked), breakMinutes: Number(row.breakMinutes) || 0, lateMinutes: Number(row.lateMinutes) || 0,
    workedMinutes: Number(row.workedMinutes) || 0, status: statuses.includes(row.status) ? row.status : "Unmarked" }));
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const campus = campusFromCookie(request);
  try {
    const [sectionRows, teacherRows] = await Promise.all([
      db.query(`${sectionQuery} ORDER BY c.name,sec.name`),
      db.query(`SELECT s.id,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.campus,s.email
        FROM staff s LEFT JOIN departments d ON d.id=s.department_id
        WHERE s.status NOT IN ('Resigned','Terminated')
          AND (s.designation REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty'
            OR d.name REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty'
            OR EXISTS (SELECT 1 FROM staff_teaching_assignments a WHERE a.staff_id=s.id AND a.active=1))
        ORDER BY s.first_name,s.last_name`),
    ]);
    const allowed = await staffSections(user);
    const sections = (sectionRows[0] as Section[]).filter((row) => (!campus || row.campus === campus) && (user.role === "admin" || allowed.includes(row.id)));
    const teachers = (teacherRows[0] as { id: number; name: string; campus: string; email: string | null }[])
      .filter((row) => (!campus || row.campus === campus) && (user.role === "admin" || row.email === user.email))
      .map(({ id, name, campus: teacherCampus }) => ({ id, name, campus: teacherCampus }));
    const allClasses = params.get("scope") === "all";
    if (allClasses || params.get("manualOptions") === "1") {
      const date = params.get("date") || "";
      const session = params.get("session") || "Morning";
      if (!datePattern.test(date) || !sessionLabels[session])
        return NextResponse.json({ error: "Choose a valid attendance date and session." }, { status: 400 });
      const eligible = (await Promise.all(sections.map(async (section) =>
        (await rosterFor(section, date, session)).map((student) => ({ ...student, sectionId: section.id,
          className: section.className, sectionName: section.sectionName, campus: section.campus })))))
        .flat();
      if (allClasses) return NextResponse.json({
        roster: eligible.filter((student) => !student.manualMarkDeleted),
        canDeleteManual: user.role === "admin",
      });
      const byId = new Map(eligible.map((student) => [student.id, student]));
      const [studentRows] = await db.query(`SELECT s.admission_no AS id,s.full_name AS name,s.status AS studentStatus,
        COALESCE(e.class_name,s.grade) AS className,COALESCE(e.section_name,s.section) AS sectionName,
        COALESCE(e.roll_number,s.roll_number,'') AS roll,s.campus
        FROM students s LEFT JOIN student_enrollments e ON e.admission_no=s.admission_no AND e.status='Active'
        ${campus ? "WHERE s.campus=?" : ""} ORDER BY s.full_name,s.admission_no`, campus ? [campus] : []);
      const manualStudents = [...new Map((studentRows as { id: string; name: string; studentStatus: string; className: string; sectionName: string; roll: string; campus: string }[])
        .filter((student) => user.role === "admin" || byId.has(student.id))
        .map((student) => byId.get(student.id) || { ...student, sectionId: 0, status: "Unmarked", reason: "", locked: 0,
          source: "", sourceDetail: "", checkInAt: "", checkOutAt: "", breakTime: "", breakMinutes: 0 })
        .map((student) => [student.id, student] as const)).values()];
      return NextResponse.json({ manualStudents });
    }
    const sectionId = Number(params.get("sectionId"));
    const date = params.get("date") || "";
    const session = params.get("session") || "Morning";
    if (!params.has("sectionId")) return NextResponse.json({ sections, teachers });
    if (!Number.isInteger(sectionId) || !sections.some((row) => row.id === sectionId) || !datePattern.test(date) || !sessionLabels[session])
      return NextResponse.json({ error: "Choose a valid section, date, and attendance session." }, { status: 400 });
    const section = sections.find((row) => row.id === sectionId)!;
    const roster = await rosterFor(section, date, session);
    const [correctionRows] = await db.query(`SELECT ac.id,au.person_code AS studentId,au.person_name AS studentName,
      ac.from_status AS 'from',ac.to_status AS 'to',ac.reason,
      DATE_FORMAT(ac.requested_at,'%d %b %Y, %h:%i %p') AS requestedAt,
      ac.state,DATE_FORMAT(ac.approved_at,'%d %b %Y, %h:%i %p') AS approvedAt
      FROM student_attendance_corrections ac JOIN attendance_records ar ON ar.id=ac.record_id
      JOIN attendance_units au ON au.id=ar.unit_id
      WHERE au.person_type='Student' AND au.unit_date=? AND au.unit_no=? AND au.campus=?
        AND au.class_name=? AND au.section_name=? ORDER BY ac.id DESC`,
    [date, sessionLabels[session], section.campus, section.className, section.sectionName]);
    const [fallbackRows] = await db.query(`SELECT id,reason,actor_name AS actorName,teacher_id AS teacherId,
      student_count AS studentCount,DATE_FORMAT(submitted_at,'%d %b %Y, %h:%i %p') AS submittedAt
      FROM student_attendance_manual_fallback_runs WHERE section_id=? AND attendance_date=? AND attendance_session=?
      ORDER BY id DESC LIMIT 1`, [section.id, date, session]);
    const [manualEntryRows] = await db.query(`SELECT m.id,ar.person_name AS studentName,ar.person_code AS studentId,
      m.status,m.reason,m.actor_name AS actorName,DATE_FORMAT(m.created_at,'%d %b %Y, %h:%i %p') AS createdAt,
      COALESCE(DATE_FORMAT(m.check_in_at,'%Y-%m-%d %H:%i'),TIME_FORMAT(m.check_in,'%H:%i'),'') AS checkIn,
      COALESCE(DATE_FORMAT(m.check_out_at,'%Y-%m-%d %H:%i'),TIME_FORMAT(m.check_out,'%H:%i'),'') AS checkOut,
      COALESCE(TIME_FORMAT(m.break_time,'%H:%i'),'') AS breakTime,
      m.break_minutes AS breakMinutes,m.previous_status AS previousStatus
      FROM student_attendance_manual_entries m JOIN attendance_records ar ON ar.id=m.record_id
      WHERE m.section_id=? AND m.attendance_date=? AND m.attendance_session=? ORDER BY m.id DESC`,
    [section.id, date, session]);
    const manualFallback = (fallbackRows as { id: number; reason: string; actorName: string; teacherId: number | null; studentCount: number; submittedAt: string }[])[0] || null;
    const savedTeacherId = Number(manualFallback?.teacherId || roster.find((row) => /^Teacher ID: \d+$/.test(row.sourceDetail))?.sourceDetail.match(/\d+$/)?.[0]) || 0;
    return NextResponse.json({ sections, teachers, roster, corrections: correctionRows, manualEntries: manualEntryRows,
      manualFallback, savedTeacherId,
      locked: roster.length > 0 && roster.every((row) => row.locked === 1) });
  } catch (error) {
    console.error("Student attendance load failed:", error);
    return NextResponse.json({ error: "Attendance data could not be loaded." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as { action?: string; recordId?: number; correctionId?: number; sectionId?: number; date?: string; session?: string; studentId?: string; status?: Status; reason?: string } | null;
  const section = await sectionFor(Number(body?.sectionId), campusFromCookie(request));
  if (!section || !datePattern.test(body?.date || "") || !sessionLabels[body?.session || ""])
    return NextResponse.json({ error: "Choose a valid attendance sheet." }, { status: 400 });
  if (user.role === "staff" && !(await staffSections(user)).includes(section.id))
    return NextResponse.json({ error: "Attendance access denied for this section." }, { status: 403 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if (body?.action === "request") {
      if (!body.studentId || !body.reason?.trim() || !statuses.includes(body.status as Status) || body.status === "Unmarked")
        { await connection.rollback(); return NextResponse.json({ error: "Choose a corrected status and provide a reason." }, { status: 400 }); }
      const [records] = await connection.query(`SELECT ar.id,ar.person_id,ar.status FROM attendance_records ar
        JOIN attendance_units au ON au.id=ar.unit_id WHERE au.person_type='Student' AND au.person_code=?
        AND au.unit_date=? AND au.unit_no=? AND au.campus=? AND au.class_name=? AND au.section_name=?
        AND ar.is_finalized=1 LIMIT 1 FOR UPDATE`,
      [body.studentId, body.date, sessionLabels[body.session!], section.campus, section.className, section.sectionName]);
      const record = (records as { id: number; person_id: number; status: Status }[])[0];
      if (!record || record.status === body.status) {
        await connection.rollback();
        return NextResponse.json({ error: "The finalized status has changed. Reload the sheet." }, { status: 409 });
      }
      await connection.query(`INSERT INTO student_attendance_corrections
        (record_id,student_id,from_status,to_status,reason,requested_by) VALUES (?,?,?,?,?,?)`,
      [record.id, record.person_id, record.status, body.status, body.reason.trim().slice(0, 500), user.name]);
    } else if (body?.action === "approve" && user.role === "admin") {
      const [rows] = await connection.query(`SELECT ac.id,ac.record_id,ac.from_status,ac.to_status,ac.reason,ac.state,ar.status
        FROM student_attendance_corrections ac JOIN attendance_records ar ON ar.id=ac.record_id
        JOIN attendance_units au ON au.id=ar.unit_id
        WHERE ac.id=? AND au.unit_date=? AND au.unit_no=? AND au.campus=? AND au.class_name=? AND au.section_name=? FOR UPDATE`,
      [Number(body.correctionId), body.date, sessionLabels[body.session!], section.campus, section.className, section.sectionName]);
      const item = (rows as { id: number; record_id: number; from_status: string; to_status: Status; reason: string; state: string; status: string }[])[0];
      if (!item || item.state !== "Pending" || item.status !== item.from_status) {
        await connection.rollback();
        return NextResponse.json({ error: "Correction is no longer pending for this status." }, { status: 409 });
      }
      await connection.query(`UPDATE attendance_records SET status=?,source='Correction',remark=?,marked_by=? WHERE id=?`,
        [item.to_status, item.reason.slice(0, 255), user.name, item.record_id]);
      await connection.query(`UPDATE student_attendance_corrections SET state='Approved',approved_by=?,approved_at=NOW() WHERE id=?`, [user.name, item.id]);
    } else {
      await connection.rollback();
      return NextResponse.json({ error: "Action not allowed." }, { status: 403 });
    }
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    console.error("Attendance correction failed:", error);
    return NextResponse.json({ error: "Correction could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only administrators can delete manual attendance." }, { status: 403 });

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const { sectionId, studentId, date, session, revision } = body ?? {};
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (typeof sectionId !== "number" || !Number.isSafeInteger(sectionId) || sectionId < 1 ||
    typeof studentId !== "string" || !studentId || studentId.length > 40 ||
    typeof date !== "string" || !datePattern.test(date) ||
    typeof session !== "string" || !Object.hasOwn(sessionLabels, session) ||
    typeof revision !== "string" || !revision || revision.length > 100 ||
    reason.length < 5 || reason.length > 500) {
    return NextResponse.json({ error: "Select a valid manual mark and enter a reason of 5 to 500 characters." }, { status: 400 });
  }

  const section = await sectionFor(sectionId, campusFromCookie(request));
  if (!section) return NextResponse.json({ error: "Section not found." }, { status: 404 });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM sections WHERE id=? FOR UPDATE", [section.id]);
    const [rows] = await connection.query(`SELECT ar.id,ar.person_id AS personId,ar.status,ar.source,
      ${recordRevision} AS revision,
      DATE_FORMAT(COALESCE(me.check_in_at,TIMESTAMP(au.unit_date,me.check_in)),'%Y-%m-%d %H:%i:%s') AS checkInAt,
      DATE_FORMAT(COALESCE(me.check_out_at,TIMESTAMP(au.unit_date,me.check_out)),'%Y-%m-%d %H:%i:%s') AS checkOutAt,
      me.break_time AS breakTime,me.break_minutes AS breakMinutes
      FROM attendance_records ar JOIN attendance_units au ON au.id=ar.unit_id
      JOIN students st ON st.id=au.person_id
      ${latestManualEntryJoin}
      WHERE au.person_type='Student' AND st.admission_no=? AND au.unit_date=? AND au.unit_no=?
        AND au.campus=? AND au.class_name=? AND au.section_name=?
      LIMIT 1 FOR UPDATE`,
    [studentId, date, sessionLabels[session], section.campus, section.className, section.sectionName]);
    const [record] = rows as { id: number; personId: number; status: Status; source: string; revision: string;
      checkInAt: string | null; checkOutAt: string | null; breakTime: string | null; breakMinutes: number | null }[];
    if (!record || record.source !== "Manual" || record.status === "Unmarked" || record.revision !== revision) {
      await connection.rollback();
      return NextResponse.json({ error: "This manual mark has changed. Refresh the sheet and try again." }, { status: 409 });
    }

    const [pending] = await connection.query(
      "SELECT id FROM student_attendance_corrections WHERE record_id=? AND state='Pending' LIMIT 1 FOR UPDATE", [record.id]);
    if ((pending as unknown[]).length) {
      await connection.rollback();
      return NextResponse.json({ error: "Resolve this student's pending correction before deleting the mark." }, { status: 409 });
    }

    await connection.query(`INSERT INTO student_attendance_manual_entries
      (record_id,section_id,student_id,attendance_date,attendance_session,status,previous_status,
       previous_check_in_at,previous_check_out_at,previous_break_time,previous_break_minutes,reason,actor_id,actor_name)
      VALUES (?,?,?,?,?,'Unmarked',?,?,?,?,?,?,?,?)`,
    [record.id, section.id, record.personId, date, session, record.status, record.checkInAt,
      record.checkOutAt, record.breakTime, record.breakMinutes, reason, user.id, user.name]);
    await connection.query(`UPDATE attendance_records SET status='Unmarked',source_detail=NULL,
      late_minutes=0,worked_minutes=0,remark=NULL,is_finalized=0,finalized_at=NULL,finalized_by=NULL,marked_by=NULL
      WHERE id=?`, [record.id]);
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    console.error("Manual attendance removal failed:", error);
    return NextResponse.json({ error: "Manual attendance could not be deleted." }, { status: 500 });
  } finally {
    connection.release();
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as { action?: "manual-mark"; sectionId?: number; teacherId?: number; date?: string; session?: string; studentId?: string; status?: Status; reason?: string; checkInAt?: string; checkOutAt?: string; breakTime?: string; mode?: "ManualFallback"; fallbackReason?: string; roster?: { id: string; status: Status; reason?: string }[] } | null;
  const sectionId = Number(body?.sectionId);
  const teacherId = Number(body?.teacherId || 0);
  const date = body?.date || "";
  const session = body?.session || "";
  if (!Number.isInteger(sectionId) || !Number.isInteger(teacherId) || teacherId < 0 || !datePattern.test(date) || !sessionLabels[session] ||
    (body?.action !== "manual-mark" && !Array.isArray(body?.roster)))
    return NextResponse.json({ error: "Choose a valid roster, date, and session." }, { status: 400 });
  if (body?.action && body.action !== "manual-mark") return NextResponse.json({ error: "Invalid attendance action." }, { status: 400 });
  const fallbackReason = typeof body.fallbackReason === "string" ? body.fallbackReason.trim() : "";
  if ((body.mode && body.mode !== "ManualFallback") ||
    (body.mode === "ManualFallback" && (fallbackReason.length < 10 || fallbackReason.length > 500)))
    return NextResponse.json({ error: "Explain the attendance outage in 10 to 500 characters." }, { status: 400 });
  const section = await sectionFor(sectionId, campusFromCookie(request));
  if (!section) return NextResponse.json({ error: "Section not found." }, { status: 404 });
  if (user.role === "staff" && !(await staffSections(user)).includes(section.id))
    return NextResponse.json({ error: "Attendance access denied for this section." }, { status: 403 });
  if (teacherId) {
    const [teacherRows] = await db.query(`SELECT st.id FROM staff st LEFT JOIN departments d ON d.id=st.department_id
      WHERE st.id=? AND st.campus=? AND st.status NOT IN ('Resigned','Terminated')
        AND (st.designation REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty'
          OR d.name REGEXP 'Teacher|Instructor|Lecturer|Professor|Faculty'
          OR EXISTS (SELECT 1 FROM staff_teaching_assignments a WHERE a.staff_id=st.id AND a.active=1))
        AND (?='admin' OR st.email=?)`, [teacherId, section.campus, user.role, user.email]);
    if (!(teacherRows as { id: number }[]).length)
      return NextResponse.json({ error: "Choose a teacher from this campus." }, { status: 400 });
  }
  if (body.action === "manual-mark") {
    const student = (await rosterFor(section, date, session)).find((row) => row.id === body.studentId);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const checkInAt = typeof body.checkInAt === "string" ? body.checkInAt.trim() : "";
    const checkOutAt = typeof body.checkOutAt === "string" ? body.checkOutAt.trim() : "";
    const breakTime = typeof body.breakTime === "string" ? body.breakTime.trim() : "";
    if (!student || !body.status || !statuses.includes(body.status) || body.status === "Unmarked")
      return NextResponse.json({ error: "Choose a student and attendance status from the current session." }, { status: 400 });
    const checked = validateManualEntry({ date, session, status: body.status, reason, checkInAt, checkOutAt, breakTime });
    if (checked.error) return NextResponse.json({ error: checked.error }, { status: 400 });
    const { lateMinutes, workedMinutes } = checked;
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query("SELECT id FROM sections WHERE id=? FOR UPDATE", [section.id]);
      const [unitRows] = await connection.query(`SELECT id FROM attendance_units WHERE person_type='Student' AND person_id=?
        AND unit_date=? AND unit_no=? AND campus=? AND class_name=? AND section_name=? LIMIT 1 FOR UPDATE`,
      [student.personId, date, sessionLabels[session], section.campus, section.className, section.sectionName]);
      let unitId = (unitRows as { id: number }[])[0]?.id;
      if (!unitId) {
        const [created] = await connection.query(`INSERT INTO attendance_units
          (person_type,person_id,person_name,person_code,campus,class_name,section_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
          VALUES ('Student',?,?,?,?,?,?,?,?,?,?,?,?)`,
        [student.personId, student.name, student.id, section.campus, section.className, section.sectionName,
          date, sessionLabels[session], session, session === "Morning" ? "08:00:00" : "09:00:00",
          session === "Morning" ? "14:00:00" : "09:40:00", session === "Morning" ? 360 : 40]);
        unitId = (created as { insertId: number }).insertId;
      }
      const [existingRecords] = await connection.query("SELECT id,status FROM attendance_records WHERE unit_id=? FOR UPDATE", [unitId]);
      const previous = (existingRecords as { id: number; status: Status }[])[0];
      const [previousEntries] = previous ? await connection.query(`SELECT
        COALESCE(DATE_FORMAT(check_in_at,'%Y-%m-%d %H:%i:%s'),IF(check_in IS NULL,NULL,CONCAT(?, ' ',check_in))) AS checkInAt,
        COALESCE(DATE_FORMAT(check_out_at,'%Y-%m-%d %H:%i:%s'),IF(check_out IS NULL,NULL,CONCAT(?, ' ',check_out))) AS checkOutAt,
        break_minutes AS breakMinutes,TIME_FORMAT(break_time,'%H:%i') AS breakTime
        FROM student_attendance_manual_entries WHERE record_id=? ORDER BY id DESC LIMIT 1`,
        [date, date, previous.id]) : [[]];
      const previousEntry = (previousEntries as { checkInAt: string | null; checkOutAt: string | null; breakMinutes: number; breakTime: string | null }[])[0];
      await connection.query(`INSERT INTO attendance_records
        (unit_id,person_type,person_id,person_name,person_code,campus,class_name,section_name,
          unit_date,unit_no,unit_label,status,source,source_detail,late_minutes,worked_minutes,remark,is_finalized,finalized_at,finalized_by,marked_by)
        VALUES (?,'Student',?,?,?,?,?,?,?,?,?,?,'Manual','Individual manual entry',?,?,?,1,NOW(),?,?)
        ON DUPLICATE KEY UPDATE status=VALUES(status),source='Manual',source_detail=VALUES(source_detail),remark=VALUES(remark),
          late_minutes=VALUES(late_minutes),worked_minutes=VALUES(worked_minutes),
          is_finalized=1,finalized_at=NOW(),finalized_by=VALUES(finalized_by),marked_by=VALUES(marked_by)`,
      [unitId, student.personId, student.name, student.id, section.campus, section.className, section.sectionName,
        date, sessionLabels[session], session, body.status, lateMinutes, workedMinutes, reason.slice(0, 255), user.name, user.name]);
      const [savedRecords] = await connection.query("SELECT id FROM attendance_records WHERE unit_id=?", [unitId]);
      const recordId = (savedRecords as { id: number }[])[0].id;
      await connection.query(`INSERT INTO student_attendance_manual_entries
        (record_id,section_id,student_id,attendance_date,attendance_session,status,previous_status,check_in,check_out,
         check_in_at,check_out_at,previous_check_in_at,previous_check_out_at,break_time,previous_break_time,
         break_minutes,previous_break_minutes,reason,actor_id,actor_name)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [recordId, section.id, student.personId, date, session, body.status,
        previous?.status || null, checkInAt ? checkInAt.slice(11) : null, checkOutAt ? checkOutAt.slice(11) : null,
        checkInAt ? checkInAt.replace("T", " ") : null, checkOutAt ? checkOutAt.replace("T", " ") : null,
        previousEntry?.checkInAt || null, previousEntry?.checkOutAt || null, breakTime || null, previousEntry?.breakTime || null, 0,
        previousEntry?.breakMinutes ?? null, reason, user.id, user.name]);
      await connection.commit();
      return NextResponse.json({ ok: true, recordId });
    } catch (error) {
      await connection.rollback();
      console.error("Individual manual student attendance failed:", error);
      return NextResponse.json({ error: "Manual attendance could not be saved." }, { status: 500 });
    } finally { connection.release(); }
  }
  const current = await rosterFor(section, date, session);
  const submitted = body.roster || [];
  if (!current.length || submitted.length !== current.length || new Set(submitted.map((row) => row.id)).size !== current.length ||
    submitted.some((row) => !current.some((student) => student.id === row.id) || !statuses.includes(row.status) || row.status === "Unmarked"))
    return NextResponse.json({ error: "Roster changed or contains unmarked students. Reload it and try again." }, { status: 409 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM sections WHERE id=? FOR UPDATE", [sectionId]);
    const [existing] = await connection.query(`SELECT au.person_id AS personId,ar.status FROM attendance_units au JOIN attendance_records ar ON ar.unit_id=au.id
      WHERE au.person_type='Student' AND au.unit_date=? AND au.unit_no=? AND au.campus=?
        AND au.class_name=? AND au.section_name=? AND ar.is_finalized=1 FOR UPDATE`,
    [date, sessionLabels[session], section.campus, section.className, section.sectionName]);
    const finalized = new Map((existing as { personId: number; status: Status }[]).map((row) => [Number(row.personId), row.status]));
    if (current.every((student) => finalized.has(student.personId)) || current.some((student) => finalized.has(student.personId) && finalized.get(student.personId) !== submitted.find((row) => row.id === student.id)?.status)) {
      await connection.rollback();
      return NextResponse.json({ error: "A finalized mark changed. Reload the roster; use corrections for locked records." }, { status: 409 });
    }
    let fallbackRunId = 0;
    if (body.mode === "ManualFallback") {
      const [run] = await connection.query(`INSERT INTO student_attendance_manual_fallback_runs
        (section_id,campus,session_name,class_name,section_name,attendance_date,attendance_session,student_count,teacher_id,reason,actor_id,actor_name)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [section.id, section.campus, section.sessionName, section.className,
        section.sectionName, date, session, current.filter((student) => !finalized.has(student.personId)).length,
        teacherId || null, fallbackReason, user.id, user.name]);
      fallbackRunId = (run as { insertId: number }).insertId;
    }
    for (const student of current) {
      if (finalized.has(student.personId)) continue;
      const entry = submitted.find((row) => row.id === student.id)!;
      const [units] = await connection.query(`SELECT id FROM attendance_units WHERE person_type='Student' AND person_id=?
        AND unit_date=? AND unit_no=? AND campus=? AND class_name=? AND section_name=? LIMIT 1 FOR UPDATE`,
      [student.personId, date, sessionLabels[session], section.campus, section.className, section.sectionName]);
      let unitId = (units as { id: number }[])[0]?.id;
      if (!unitId) {
        const [result] = await connection.query(`INSERT INTO attendance_units
          (person_type,person_id,person_name,person_code,campus,class_name,section_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
          VALUES ('Student',?,?,?,?,?,?,?,?,?,?,?,?)`,
        [student.personId, student.name, student.id, section.campus, section.className, section.sectionName,
          date, sessionLabels[session], session, session === "Morning" ? "08:00:00" : "09:00:00",
          session === "Morning" ? "14:00:00" : "09:40:00", session === "Morning" ? 360 : 40]);
        unitId = (result as { insertId: number }).insertId;
      }
      await connection.query(`INSERT INTO attendance_records
        (unit_id,person_type,person_id,person_name,person_code,campus,class_name,section_name,
          unit_date,unit_no,unit_label,status,source,source_detail,remark,is_finalized,finalized_at,finalized_by,marked_by)
        VALUES (?,'Student',?,?,?,?,?,?,?,?,?,?,?,?,?,1,NOW(),?,?)
        ON DUPLICATE KEY UPDATE status=VALUES(status),source=VALUES(source),source_detail=VALUES(source_detail),remark=VALUES(remark),is_finalized=1,
          finalized_at=NOW(),finalized_by=VALUES(finalized_by),marked_by=VALUES(marked_by)`,
      [unitId, student.personId, student.name, student.id, section.campus, section.className,
        section.sectionName, date, sessionLabels[session], session, entry.status,
        student.status === entry.status && ["Biometric", "Barcode", "Facial", "Import"].includes(student.source) ? student.source : "Manual",
        fallbackRunId ? `Manual fallback #${fallbackRunId}` :
          student.status === entry.status && ["Biometric", "Barcode", "Facial", "Import"].includes(student.source) ? student.sourceDetail :
          teacherId ? `Teacher ID: ${teacherId}` : null,
        String(entry.reason || "").slice(0, 255), user.name, user.name]);
    }
    await connection.commit();
    return NextResponse.json({ ok: true, fallbackRunId: fallbackRunId || null });
  } catch (error) {
    await connection.rollback();
    console.error("Student attendance submission failed:", error);
    return NextResponse.json({ error: "Attendance could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}
