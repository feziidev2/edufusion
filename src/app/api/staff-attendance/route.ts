import { staffSheet } from "@/lib/staff-attendance-sheet";
import { reviewSheet, transitionReview } from "@/lib/staff-attendance-workflow";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

const schoolDate = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());


export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff")
    return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const date = params.get("date") || schoolDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    return NextResponse.json({ error: "Choose a valid attendance date." }, { status: 400 });
  const campus = campusFromCookie(request);
  try {
    const sheet = await staffSheet(db, date, user, campus);
    const policy = params.get("policy") || "Morning (08:00 - 16:00)";
    const rows = await reviewSheet(db, sheet, date, policy);
    return NextResponse.json({ date, canApprove: user.role === "admin", rows });
  } catch (error) {
    console.error("Staff attendance sheet load failed:", error);
    return NextResponse.json({ error: "Staff attendance could not be loaded." }, { status: 500 });
  }
}

const manualStatuses = ["Present", "Absent", "Late", "Half Day", "Approved Leave", "Field Duty"] as const;
type ManualStatus = (typeof manualStatuses)[number];
const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
const toSeconds = (value: string) => {
  const [hours, minutes, seconds = 0] = value.split(":").map(Number);
  return hours * 3600 + minutes * 60 + seconds;
};

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff")
    return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as {
    employeeId?: string; date?: string; status?: ManualStatus; checkIn?: string;
    checkOut?: string; breakMinutes?: number; reason?: string;
  } | null;
  const employeeId = typeof body?.employeeId === "string" ? body.employeeId.trim() : "";
  const date = body?.date || "";
  const status = body?.status;
  const checkIn = body?.checkIn || "";
  const checkOut = body?.checkOut || "";
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const breakMinutes = Number(body?.breakMinutes || 0);
  if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
    !status || !manualStatuses.includes(status) || !reason || reason.length > 500 ||
    !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 180 ||
    (checkIn && !validTime(checkIn)) || (checkOut && !validTime(checkOut)) ||
    (checkOut && (!checkIn || toSeconds(checkOut) <= toSeconds(checkIn))) ||
    (["Present", "Late", "Half Day"].includes(status) && !checkIn) ||
    (["Absent", "Approved Leave"].includes(status) && (checkIn || checkOut)))
    return NextResponse.json({ error: "Choose a valid status, time, and reason for the manual mark." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [staffRows] = await connection.query(`SELECT s.id,s.employee_id AS employeeId,
      TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
      COALESCE(d.name,'Unassigned') AS department,s.campus,s.shift,s.email,s.status
      FROM staff s LEFT JOIN departments d ON d.id=s.department_id
      WHERE s.employee_id=? FOR UPDATE`, [employeeId]);
    const staff = (staffRows as { id: number; employeeId: string; name: string; department: string; campus: string; shift: string; email: string | null; status: string }[])[0];
    const campus = campusFromCookie(request);
    if (!staff || !["Active", "Probation", "On Leave"].includes(staff.status) || (campus && staff.campus !== campus) ||
      (user.role === "staff" && (!staff.email || staff.email !== user.email))) {
      await connection.rollback();
      return NextResponse.json({ error: "Staff member is not available for manual attendance." }, { status: 403 });
    }
    const [units] = await connection.query(`SELECT id FROM attendance_units WHERE person_type='Staff'
      AND person_id=? AND unit_date=? AND unit_no=1 ORDER BY id LIMIT 1 FOR UPDATE`, [staff.id, date]);
    let unitId = (units as { id: number }[])[0]?.id;
    if (!unitId) {
      const startsAt = staff.shift === "Evening" ? "12:00:00" : "08:00:00";
      const endsAt = staff.shift === "Evening" ? "20:00:00" : "16:00:00";
      const [insert] = await connection.query(`INSERT INTO attendance_units
        (person_type,person_id,person_name,person_code,campus,department_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
        VALUES ('Staff',?,?,?,?,?,?,1,'Daily',?,?,480)`,
      [staff.id, staff.name, staff.employeeId, staff.campus, staff.department, date, startsAt, endsAt]);
      unitId = (insert as { insertId: number }).insertId;
    }
    const [records] = await connection.query(`SELECT status,source FROM attendance_records WHERE unit_id=? FOR UPDATE`, [unitId]);
    const previous = (records as { status: string; source: string }[])[0];
    const [barcodeRows] = await connection.query(`SELECT id FROM staff_barcode_attendance_events
      WHERE staff_id=? AND scanned_at>=? AND scanned_at<DATE_ADD(?,INTERVAL 1 DAY) LIMIT 1`, [staff.id, date, date]);
    const previousSource = previous?.source || ((barcodeRows as { id: number }[]).length ? "Barcode" : null);
    await connection.query(`INSERT INTO staff_manual_attendance_log
      (staff_id,attendance_date,status,check_in,check_out,break_minutes,reason,previous_status,previous_source,actor)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [staff.id, date, status, checkIn || null, checkOut || null, breakMinutes, reason,
      previous?.status || null, previousSource, user.name]);
    const shiftStart = staff.shift === "Evening" ? 12 * 3600 : 8 * 3600;
    const lateMinutes = checkIn ? Math.max(0, Math.floor((toSeconds(checkIn) - shiftStart - 600) / 60)) : 0;
    const workedMinutes = checkIn && checkOut ? Math.max(0, Math.floor((toSeconds(checkOut) - toSeconds(checkIn)) / 60) - breakMinutes) : 0;
    await connection.query(`INSERT INTO attendance_records
      (unit_id,person_type,person_id,person_name,person_code,campus,department_name,
        unit_date,unit_no,unit_label,status,source,source_detail,late_minutes,worked_minutes,
        remark,is_finalized,finalized_at,finalized_by,marked_by)
      VALUES (?,'Staff',?,?,?,?,?, ?,1,'Daily',?,'Manual','Biometric fallback',?,?,?,0,NULL,NULL,?)
      ON DUPLICATE KEY UPDATE status=VALUES(status),source='Manual',source_detail=VALUES(source_detail),
        late_minutes=VALUES(late_minutes),worked_minutes=VALUES(worked_minutes),remark=VALUES(remark),
        is_finalized=0,finalized_at=NULL,finalized_by=NULL,marked_by=VALUES(marked_by)`,
    [unitId, staff.id, staff.name, staff.employeeId, staff.campus, staff.department,
      date, status, lateMinutes, workedMinutes, reason.slice(0, 255), user.name]);
    await connection.query("DELETE FROM staff_attendance_reviews WHERE staff_id=? AND attendance_date=?", [staff.id,date]);
    const row = (await staffSheet(connection, date, user, campus)).find(entry => entry.id === employeeId);
    await connection.commit();
    return NextResponse.json({ ok: true, date, row: row ? { ...row, finalizedAt: null, approvedAt: null, approvedBy: null } : null });
  } catch (error) {
    await connection.rollback();
    console.error("Manual staff attendance failed:", error);
    return NextResponse.json({ error: "Manual attendance could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}

export async function PATCH(request: Request) {
 const user=await getSessionUser();
 if(!user) return NextResponse.json({error:"Unauthorized"},{status:401});
 if(user.role!=="admin") return NextResponse.json({error:"Only an administrator can finalize or approve staff attendance."},{status:403});
 return transitionReview(request,user);
}
