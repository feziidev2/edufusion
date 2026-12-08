import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

/**
 * Facial recognition attendance enrollment (PRD module 13).
 *
 * GET  — real student and staff directory for the enrollment station plus the
 *        active face enrollments with their consent references.
 * POST — saves one consent-based enrollment (or re-enrolls the same person).
 *
 * Only the consent registry is stored here; biometric templates stay inside
 * the restricted attendance workflow and never leave the server.
 */

type PersonType = "Student" | "Staff";

type StudentRow = {
  personId: number; personCode: string; personName: string; campus: string;
  className: string | null; sectionName: string | null; roll: string | null; status: string;
};
type StaffRow = {
  personId: number; personCode: string; personName: string; campus: string;
  department: string | null; designation: string | null; status: string; email: string | null;
};
type Person = {
  key: string; personType: PersonType; personId: number; personCode: string; personName: string;
  campus: string; detail: string; eligible: boolean; permission: string;
};
type EnrollmentRow = {
  id: number; personType: PersonType; personId: number; personCode: string; personName: string;
  campus: string; consentRef: string; enrolledAt: string; enrolledBy: string;
};
type Enrollment = {
  key: string; personType: PersonType; personId: number; personCode: string; personName: string;
  campus: string; detail: string; consentRef: string; enrolledAt: string; enrolledBy: string; status: "Active";
};

// One enrollment row per person, preferring the current session's enrollment
// (Active or Completed), then any Active one, then the most recent — so the
// shown class matches the attendance sheet the person appears on.
const bestStudentEnrollment = `LEFT JOIN student_enrollments e ON e.id=(
  SELECT e2.id FROM student_enrollments e2
  WHERE e2.admission_no=s.admission_no
  ORDER BY (e2.session_name=(SELECT name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1)) DESC,
    (e2.status='Active') DESC,e2.id DESC LIMIT 1)`;

const enrollmentSelect = `SELECT fe.id,fe.person_type AS personType,fe.person_id AS personId,
    fe.person_code AS personCode,fe.person_name AS personName,fe.campus,
    fe.consent_ref AS consentRef,DATE_FORMAT(fe.enrolled_at,'%d %b %Y, %h:%i %p') AS enrolledAt,
    fe.enrolled_by AS enrolledBy
  FROM facial_enrollments fe WHERE fe.status='Active'`;

const studentDetail = (row: Pick<StudentRow, "className" | "sectionName" | "roll">) => {
  const classSection = row.className && row.sectionName ? `${row.className} - ${row.sectionName}` : row.className || row.sectionName || "";
  return [classSection, row.roll ? `Roll ${row.roll}` : ""].filter(Boolean).join(" · ") || "Class not assigned";
};
const staffDetail = (row: Pick<StaffRow, "department" | "designation">) =>
  [row.department, row.designation].filter(Boolean).join(" · ") || "Unassigned";

const personKey = (personType: PersonType, personId: number) => `${personType}:${personId}`;

const studentPerson = (row: StudentRow): Person => ({
  key: personKey("Student", row.personId), personType: "Student", personId: row.personId,
  personCode: row.personCode, personName: row.personName, campus: row.campus,
  detail: studentDetail(row), eligible: true, permission: "Guardian consent record required",
});

const staffPerson = (row: StaffRow): Person => ({
  key: personKey("Staff", row.personId), personType: "Staff", personId: row.personId,
  personCode: row.personCode, personName: row.personName, campus: row.campus,
  detail: staffDetail(row), eligible: true, permission: "Staff consent record required",
});

async function loadStudents(campus: string): Promise<StudentRow[]> {
  const [rows] = await db.query(`SELECT s.id AS personId,s.admission_no AS personCode,s.full_name AS personName,
      COALESCE(s.campus,'') AS campus,s.status,
      COALESCE(e.class_name,s.grade) AS className,COALESCE(e.section_name,s.section) AS sectionName,
      COALESCE(e.roll_number,'') AS roll
    FROM students s ${bestStudentEnrollment}
    WHERE s.status IN ('Active','On Leave')
      AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='student'
        AND r.record_id=s.id AND r.restored_at IS NULL)
      ${campus ? "AND s.campus=?" : ""}
    ORDER BY s.full_name,s.id`, campus ? [campus] : []);
  return rows as StudentRow[];
}

async function loadStaff(campus: string): Promise<StaffRow[]> {
  const [rows] = await db.query(`SELECT s.id AS personId,s.employee_id AS personCode,
      TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS personName,
      COALESCE(s.campus,'') AS campus,s.status,s.email,
      COALESCE(d.name,'Unassigned') AS department,COALESCE(s.designation,'') AS designation
    FROM staff s LEFT JOIN departments d ON d.id=s.department_id
    WHERE s.status IN ('Active','Probation','On Leave')
      AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff'
        AND r.record_id=s.id AND r.restored_at IS NULL)
      ${campus ? "AND s.campus=?" : ""}
    ORDER BY s.first_name,s.last_name,s.id`, campus ? [campus] : []);
  return rows as StaffRow[];
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff")
    return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const campus = campusFromCookie(request);
  try {
    const [students, staff] = await Promise.all([loadStudents(campus), loadStaff(campus)]);
    const persons: Person[] = [...students.map(studentPerson), ...staff.map(staffPerson)];
    const byKey = new Map(persons.map((person) => [person.key, person]));
    const [rows] = await db.query(`${enrollmentSelect} ${campus ? "AND fe.campus=?" : ""}
      ORDER BY fe.enrolled_at DESC,fe.id DESC`, campus ? [campus] : []);
    const enrollments: Enrollment[] = (rows as EnrollmentRow[]).map((row) => {
      const person = byKey.get(personKey(row.personType, row.personId));
      return {
        key: personKey(row.personType, row.personId), personType: row.personType, personId: row.personId,
        personCode: person?.personCode || row.personCode, personName: person?.personName || row.personName,
        campus: row.campus, detail: person?.detail || "Record removed", consentRef: row.consentRef,
        enrolledAt: row.enrolledAt, enrolledBy: row.enrolledBy, status: "Active",
      };
    });
    return NextResponse.json({ persons, enrollments });
  } catch (error) {
    console.error("Facial enrollment directory load failed:", error);
    return NextResponse.json({ error: "Students and staff could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "staff")
    return NextResponse.json({ error: "Attendance access denied." }, { status: 403 });
  const body = await request.json().catch(() => null) as {
    action?: unknown; personType?: unknown; personId?: unknown; consentRef?: unknown; consentConfirmed?: unknown;
  } | null;
  if (body?.action !== "enroll")
    return NextResponse.json({ error: "Unknown facial enrollment action." }, { status: 400 });
  const personType = body.personType;
  const personId = Number(body.personId);
  const consentRef = typeof body.consentRef === "string" ? body.consentRef.trim() : "";
  if ((personType !== "Student" && personType !== "Staff") || !Number.isSafeInteger(personId) || personId < 1)
    return NextResponse.json({ error: "Choose an existing student or staff member." }, { status: 400 });
  if (!consentRef || consentRef.length > 120)
    return NextResponse.json({ error: "Consent record reference is required." }, { status: 400 });
  if (body.consentConfirmed !== true)
    return NextResponse.json({ error: "Consent confirmation is required before enrollment." }, { status: 400 });
  const scope = campusFromCookie(request);
  try {
    let person: Person;
    if (personType === "Student") {
      const [rows] = await db.query(`SELECT s.id AS personId,s.admission_no AS personCode,s.full_name AS personName,
          COALESCE(e.campus,s.campus) AS campus,s.status,
          COALESCE(e.class_name,s.grade) AS className,COALESCE(e.section_name,s.section) AS sectionName,
          COALESCE(e.roll_number,'') AS roll
        FROM students s ${bestStudentEnrollment}
        WHERE s.id=? LIMIT 1`, [personId]);
      const student = (rows as StudentRow[])[0];
      if (!student || !["Active", "On Leave"].includes(student.status))
        return NextResponse.json({ error: "Student is not active." }, { status: 404 });
      if (scope && scope !== student.campus)
        return NextResponse.json({ error: "Choose a person from the authorized campus." }, { status: 403 });
      if (user.role === "staff") {
        const [assigned] = await db.query(`SELECT 1 FROM staff s WHERE s.email=? AND s.status NOT IN ('Resigned','Terminated')
          AND EXISTS (SELECT 1 FROM staff_teaching_assignments a WHERE a.staff_id=s.id AND a.active=1
            AND a.class_name=? AND (a.section_name IS NULL OR a.section_name=?)) LIMIT 1`,
        [user.email, student.className, student.sectionName]);
        if (!(assigned as object[]).length)
          return NextResponse.json({ error: "You cannot enroll this student." }, { status: 403 });
      }
      person = studentPerson(student);
    } else {
      const [rows] = await db.query(`SELECT s.id AS personId,s.employee_id AS personCode,
          TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS personName,
          COALESCE(s.campus,'') AS campus,s.status,s.email,
          COALESCE(d.name,'Unassigned') AS department,COALESCE(s.designation,'') AS designation
        FROM staff s LEFT JOIN departments d ON d.id=s.department_id
        WHERE s.id=? LIMIT 1`, [personId]);
      const staff = (rows as StaffRow[])[0];
      if (!staff || !["Active", "Probation", "On Leave"].includes(staff.status))
        return NextResponse.json({ error: "Staff member is not active." }, { status: 404 });
      if (scope && scope !== staff.campus)
        return NextResponse.json({ error: "Choose a person from the authorized campus." }, { status: 403 });
      if (user.role === "staff" && staff.email !== user.email)
        return NextResponse.json({ error: "You can enroll only your own record." }, { status: 403 });
      person = staffPerson(staff);
    }
    await db.query(`INSERT INTO facial_enrollments
        (person_type,person_id,person_code,person_name,campus,consent_ref,consent_confirmed,enrolled_by)
        VALUES (?,?,?,?,?,?,1,?)
      ON DUPLICATE KEY UPDATE person_code=VALUES(person_code),person_name=VALUES(person_name),
        consent_ref=VALUES(consent_ref),consent_confirmed=1,status='Active',revoked_at=NULL,
        enrolled_by=VALUES(enrolled_by),enrolled_at=CURRENT_TIMESTAMP`,
    [person.personType, person.personId, person.personCode, person.personName, person.campus,
      consentRef, user.name]);
    const [rows] = await db.query(`${enrollmentSelect} AND fe.person_type=? AND fe.person_id=? AND fe.campus=? LIMIT 1`,
      [person.personType, person.personId, person.campus]);
    const saved = (rows as EnrollmentRow[])[0];
    const enrollment: Enrollment = {
      key: person.key, personType: person.personType, personId: person.personId, personCode: person.personCode,
      personName: person.personName, campus: person.campus, detail: person.detail, consentRef: saved?.consentRef || consentRef,
      enrolledAt: saved?.enrolledAt || "", enrolledBy: saved?.enrolledBy || user.name, status: "Active",
    };
    return NextResponse.json({ ok: true, enrollment });
  } catch (error) {
    console.error("Facial enrollment save failed:", error);
    return NextResponse.json({ error: "Face enrollment could not be saved." }, { status: 500 });
  }
}