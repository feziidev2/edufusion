import { randomUUID } from "node:crypto";
import { generateAuthenticationOptions, verifyAuthenticationResponse, type AuthenticationResponseJSON } from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

const schoolTime = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
};

type Person = {
  id: number; code: string; name: string; campus: string; status: string;
  className?: string; sectionName?: string; department?: string; shift?: string;
};

type Challenge = { challenge: string; campus: string };
type Credential = { id: number; person_type: "Student" | "Staff"; person_id: number; campus: string;
  credential_id: string; public_key: Buffer; counter: number; transports: string | null };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff") return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const url = new URL(request.url);
  const campus = url.searchParams.get("campus")?.trim() || "";
  const scope = campusFromCookie(request);
  if (!campus || (scope && scope !== campus))
    return NextResponse.json({ error: "Choose an authorized campus." }, { status: 400 });
  try {
    const [rows] = await db.query("SELECT id FROM biometric_credentials WHERE campus=? AND revoked_at IS NULL LIMIT 1", [campus]);
    if (!(rows as { id: number }[]).length)
      return NextResponse.json({ error: "No saved fingerprint credentials for this campus. Register each person once in the Register Fingerprint step." }, { status: 409 });
    const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: "required", allowCredentials: [] });
    const token = randomUUID();
    await db.query(`INSERT INTO biometric_challenges (token,challenge,purpose,campus,actor_id,expires_at)
      VALUES (?,?,'Attendance',?,?,DATE_ADD(NOW(),INTERVAL 5 MINUTE))`,
    [token, options.challenge, campus, user.id]);
    return NextResponse.json({ token, options });
  } catch (error) {
    console.error("Biometric scan start failed:", error);
    return NextResponse.json({ error: "Fingerprint scan could not be started." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff")
    return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });

  const body = await request.json().catch(() => null) as { token?: unknown; response?: AuthenticationResponseJSON } | null;
  if (typeof body?.token !== "string" || !body.response?.id)
    return NextResponse.json({ error: "A verified fingerprint scan is required." }, { status: 400 });
  const scope = campusFromCookie(request);
  const rp = new URL(request.url);

  const now = schoolTime();
  const date = now.slice(0, 10);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [challengeRows] = await connection.query(`SELECT challenge,campus FROM biometric_challenges
      WHERE token=? AND purpose='Attendance' AND actor_id=? AND used_at IS NULL AND expires_at>NOW() FOR UPDATE`,
    [body.token, user.id]);
    const pending = (challengeRows as Challenge[])[0];
    if (!pending || (scope && scope !== pending.campus)) {
      await connection.rollback();
      return NextResponse.json({ error: "Scan session expired. Scan again." }, { status: 409 });
    }
    const [credentialRows] = await connection.query(`SELECT id,person_type,person_id,campus,credential_id,public_key,counter,transports
      FROM biometric_credentials WHERE credential_id=? AND revoked_at IS NULL FOR UPDATE`, [body.response.id]);
    const savedCredential = (credentialRows as Credential[])[0];
    if (!savedCredential || savedCredential.campus !== pending.campus) {
      await connection.rollback();
      return NextResponse.json({ error: "This fingerprint is not registered for the selected campus." }, { status: 404 });
    }
    let verified;
    try {
      verified = await verifyAuthenticationResponse({ response: body.response,
        expectedChallenge: pending.challenge, expectedOrigin: rp.origin, expectedRPID: rp.hostname,
        credential: { id: savedCredential.credential_id, publicKey: new Uint8Array(savedCredential.public_key),
          counter: Number(savedCredential.counter), transports: savedCredential.transports ? JSON.parse(savedCredential.transports) : undefined },
        requireUserVerification: true });
    } catch {
      await connection.rollback();
      return NextResponse.json({ error: "Fingerprint verification failed. Scan again." }, { status: 403 });
    }
    if (!verified.verified) {
      await connection.rollback();
      return NextResponse.json({ error: "Fingerprint verification failed. Scan again." }, { status: 403 });
    }
    const personType = savedCredential.person_type;
    const personId = Number(savedCredential.person_id);
    const campus = savedCredential.campus;
    await connection.query("UPDATE biometric_credentials SET counter=? WHERE id=?", [verified.authenticationInfo.newCounter, savedCredential.id]);
    await connection.query("UPDATE biometric_challenges SET used_at=NOW() WHERE token=?", [body.token]);
    let person: Person | undefined;
    let manualPreserved = false;
    if (personType === "Student") {
      const [years] = await connection.query("SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1");
      const sessionName = (years as { name: string }[])[0]?.name;
      if (!sessionName) { await connection.rollback(); return NextResponse.json({ error: "No active academic session is configured." }, { status: 409 }); }
      const [rows] = await connection.query(`SELECT st.id,st.admission_no AS code,st.full_name AS name,
          COALESCE(e.campus,st.campus) AS campus,st.status,
          COALESCE(e.class_name,st.grade) AS className,COALESCE(e.section_name,st.section) AS sectionName,e.id AS enrollmentId
          -- session match, then Active, then most recent enrollment wins
        FROM students st LEFT JOIN student_enrollments e ON e.admission_no=st.admission_no
        WHERE st.id=?
        ORDER BY (e.session_name=?) DESC,(e.status='Active') DESC,e.id DESC LIMIT 1 FOR UPDATE`, [personId, sessionName]);
      const student = (rows as (Person & { enrollmentId: number | null })[])[0];
      if (!student || !["Active", "On Leave"].includes(student.status) || student.campus !== campus ||
        !student.className || !student.sectionName) {
        await connection.rollback();
        return NextResponse.json({ error: "Student is not active in this campus and session." }, { status: 404 });
      }
      if (user.role === "staff") {
        const [assigned] = await connection.query(`SELECT 1 FROM staff s
          LEFT JOIN section_management sm ON sm.teacher_staff_id=s.id AND sm.campus=? AND sm.session_name=?
          LEFT JOIN sections sec ON sec.id=sm.section_id
          LEFT JOIN classes c ON c.id=sec.class_id
          WHERE s.email=? AND s.status NOT IN ('Resigned','Terminated')
            AND ((c.name=? AND sec.name=?) OR EXISTS (
              SELECT 1 FROM staff_teaching_assignments a WHERE a.staff_id=s.id AND a.active=1
                AND a.class_name=? AND (a.section_name IS NULL OR a.section_name=?))) LIMIT 1`,
        [campus, sessionName, user.email, student.className, student.sectionName, student.className, student.sectionName]);
        if (!(assigned as { 1: number }[]).length) {
          await connection.rollback();
          return NextResponse.json({ error: "You cannot mark this student's attendance." }, { status: 403 });
        }
      }
      person = student;
    } else {
      const [rows] = await connection.query(`SELECT s.id,s.employee_id AS code,
          TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,s.campus,s.status,
          COALESCE(d.name,'Unassigned') AS department,s.shift,s.email
        FROM staff s LEFT JOIN departments d ON d.id=s.department_id WHERE s.id=? FOR UPDATE`, [personId]);
      const staff = (rows as (Person & { email: string | null })[])[0];
      if (!staff || !["Active", "Probation", "On Leave"].includes(staff.status) || staff.campus !== campus ||
        (user.role === "staff" && staff.email !== user.email)) {
        await connection.rollback();
        return NextResponse.json({ error: "Staff member is not available for attendance." }, { status: 403 });
      }
      const [manual] = await connection.query("SELECT id FROM staff_manual_attendance_log WHERE staff_id=? AND attendance_date=? LIMIT 1", [personId, date]);
      manualPreserved = (manual as { id: number }[]).length > 0;
      person = staff;
    }

    const [previous] = await connection.query(`SELECT direction,source,TIMESTAMPDIFF(SECOND,punch_at,?) AS secondsAgo
      FROM attendance_punches WHERE person_type=? AND person_id=? AND punch_date=? AND quality='Accepted'
      ORDER BY punch_at DESC,id DESC LIMIT 1 FOR UPDATE`, [now, personType, personId, date]);
    const last = (previous as { direction: "In" | "Out"; source: string; secondsAgo: number }[])[0];
    if (last && last.secondsAgo < 30) {
      await connection.commit();
      return NextResponse.json({ ok: true, alreadyMarked: true,
        message: "Repeat scan ignored within 30 seconds. Existing attendance remains unchanged." });
    }
    if (personType === "Student" && last) {
      await connection.commit();
      return NextResponse.json({ ok: true, alreadyMarked: true,
        message: `Student attendance is already marked today via ${last.source}.` });
    }
    if (personType === "Staff" && last?.direction === "Out") {
      await connection.commit();
      return NextResponse.json({ ok: true, alreadyMarked: true,
        message: `Staff check-in and check-out are already recorded today via ${last.source}. ${manualPreserved ? "The manual attendance status remains unchanged." : ""}`.trim() });
    }
    const direction = personType === "Staff" && last?.direction === "In" ? "Out" : "In";
    const [units] = await connection.query(`SELECT id FROM attendance_units WHERE person_type=? AND person_id=?
      AND unit_date=? AND unit_no=1 ORDER BY id LIMIT 1 FOR UPDATE`, [personType, personId, date]);
    let unitId = (units as { id: number }[])[0]?.id;
    if (personType === "Student") {
      const [locked] = await connection.query(`SELECT ar.id FROM attendance_records ar JOIN attendance_units au ON au.id=ar.unit_id
        WHERE au.person_type='Student' AND au.unit_date=? AND au.unit_no=1
          AND au.campus=? AND au.class_name=? AND au.section_name=?
          AND ar.is_finalized=1 LIMIT 1 FOR UPDATE`,
        [date, campus, person.className, person.sectionName]);
      if ((locked as { id: number }[]).length) {
        await connection.rollback();
        return NextResponse.json({ error: "Student attendance sheet is finalized. Request a correction instead." }, { status: 409 });
      }
    }
    if (!unitId) {
      const [insert] = await connection.query(`INSERT INTO attendance_units
        (person_type,person_id,person_name,person_code,campus,class_name,section_name,department_name,
          unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
        VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
      [personType, personId, person.name, person.code, campus, person.className || null, person.sectionName || null,
        person.department || null, date, personType === "Student" ? "Morning" : "Daily", "08:00:00",
        personType === "Student" ? "14:00:00" : "16:00:00", personType === "Student" ? 360 : 480]);
      unitId = (insert as { insertId: number }).insertId;
    }
    await connection.query(`INSERT INTO attendance_punches
      (person_type,person_id,person_name,person_code,campus,class_name,section_name,department_name,
        punch_at,punch_date,direction,source,device_code,quality,matched_unit_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'Biometric','Laptop Windows Hello','Accepted',?)`,
    [personType, personId, person.name, person.code, campus, person.className || null, person.sectionName || null,
      person.department || null, now, date, direction, unitId]);
    if (personType === "Student") {
      await connection.query(`INSERT INTO attendance_records
        (unit_id,person_type,person_id,person_name,person_code,campus,class_name,section_name,
          unit_date,unit_no,unit_label,status,source,source_detail,is_finalized,marked_by)
        VALUES (?,'Student',?,?,?,?,?,?,?,1,'Morning','Present','Biometric','Laptop Windows Hello',0,?)
        ON DUPLICATE KEY UPDATE status='Present',source='Biometric',source_detail='Laptop Windows Hello',marked_by=VALUES(marked_by)`,
      [unitId, personId, person.name, person.code, campus, person.className, person.sectionName, date, user.name]);
    } else {
      const shiftStart = person.shift === "Evening" ? 12 : 8;
      const [firstInRows] = await connection.query(`SELECT DATE_FORMAT(punch_at,'%H:%i:%s') AS time
        FROM attendance_punches WHERE person_type='Staff' AND person_id=? AND punch_date=?
          AND direction='In' AND quality='Accepted' ORDER BY punch_at,id LIMIT 1`, [personId, date]);
      const firstIn = (firstInRows as { time: string }[])[0]?.time || now.slice(11);
      const [hour, minute] = firstIn.split(":").map(Number);
      const lateMinutes = Math.max(0, hour * 60 + minute - shiftStart * 60 - 10);
      const status = lateMinutes ? "Late" : "Present";
      const workedMinutes = direction === "Out" ? Math.max(0, Math.floor((Date.parse(`${date}T${now.slice(11)}Z`) - Date.parse(`${date}T${firstIn}Z`)) / 60000)) : 0;
      const [existing] = await connection.query("SELECT source FROM attendance_records WHERE unit_id=? FOR UPDATE", [unitId]);
      manualPreserved ||= (existing as { source: string }[])[0]?.source === "Manual";
      if (!manualPreserved) {
        await connection.query(`INSERT INTO attendance_records
          (unit_id,person_type,person_id,person_name,person_code,campus,department_name,
            unit_date,unit_no,unit_label,status,source,source_detail,late_minutes,worked_minutes,is_finalized,marked_by)
          VALUES (?,'Staff',?,?,?,?,?, ?,1,'Daily',?,'Biometric','Laptop Windows Hello',?,?,0,?)
          ON DUPLICATE KEY UPDATE status=VALUES(status),source='Biometric',source_detail=VALUES(source_detail),
            late_minutes=VALUES(late_minutes),worked_minutes=VALUES(worked_minutes),marked_by=VALUES(marked_by)`,
        [unitId, personId, person.name, person.code, campus, person.department, date, status, lateMinutes, workedMinutes, user.name]);
      }
    }
    await connection.commit();
    return NextResponse.json({ ok: true, personType, personId, personCode: person.code, name: person.name,
      direction, date, time: now.slice(11), manualPreserved });
  } catch (error) {
    await connection.rollback();
    console.error("Biometric attendance save failed:", error);
    return NextResponse.json({ error: "Biometric attendance could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}
