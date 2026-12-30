import { breakSummary, changeBreak, BreakConflict } from "@/lib/teacher-breaks";
import { bulkSalaryShares, type SalaryAllocationLine } from "@/lib/payroll-allocation";
import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import type { SessionUser } from "@/lib/session";
import { MARKSHEET_BODY_LIMIT, optedOutMobiles, relayWhatsAppMessageResult, waChannel, waProviderNote, type MarksheetChannel } from "@/lib/marksheet-wa";

/**
 * The teacher portal API for the mobile app.
 *
 * A teacher signs in with the school email and password (the same sign-in
 * the web console uses) and the app then talks to this one door. Everything
 * is scoped to the signed-in teacher: their own classes, their own roster,
 * the diary entries they wrote, the exams they coordinate, their own
 * check-in and their own payslip.
 *
 * The numbers come from the same tables the web console reads, so the desk
 * and the phone never disagree.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store", ...extra } });

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const text = (value: unknown) => (typeof value === "string" ? value.trim() : value == null ? "" : String(value));
const num = (value: unknown) => Number(value || 0);

const dayFmt = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const timeFmt = new Intl.DateTimeFormat("sv-SE", { timeStyle: "short", hourCycle: "h23", timeZone: "Asia/Karachi" });
const pktDay = (value: unknown) => (value instanceof Date ? dayFmt.format(value) : String(value || "").slice(0, 10));
const todayKey = () => dayFmt.format(new Date());
/** JS weekday (Sun=0..Sat=6) onto the timetable's Monday=1 … Sunday=7. */
const weekdayOf = (date = new Date()) => {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Asia/Karachi" }).format(date);
  return { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[day] || 1;
};

const STATUSES = ["Present", "Absent", "Late", "Approved Leave", "Half Day"];

/* --------------------------------------------------------------- helpers */

type StaffRow = {
  id: number;
  employeeId: string;
  name: string;
  campus: string;
  designation: string;
  department: string;
};

/** The staff record behind the signed-in user: exact email first, then name. */
async function staffFor(user: SessionUser): Promise<StaffRow | null> {
  const byEmail = await query<Row>(
    `SELECT s.id, s.employee_id, TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS name,
            s.campus, s.designation, COALESCE(d.name, '') AS department
       FROM staff s LEFT JOIN departments d ON d.id = s.department_id
      WHERE s.email = ? LIMIT 1`,
    [user.email],
  );
  let row = byEmail[0];
  if (!row) {
    const first = clean(user.name).split(/\s+/)[0];
    if (first) {
      const byName = await query<Row>(
        `SELECT s.id, s.employee_id, TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS name,
                s.campus, s.designation, COALESCE(d.name, '') AS department
           FROM staff s LEFT JOIN departments d ON d.id = s.department_id
          WHERE LOWER(s.first_name) = LOWER(?) LIMIT 2`,
        [first],
      );
      if (byName.length === 1) row = byName[0];
    }
  }
  if (!row) return null;
  return {
    id: num(row.id),
    employeeId: text(row.employee_id),
    name: text(row.name) || user.name,
    campus: text(row.campus) || "Main Campus",
    designation: text(row.designation),
    department: text(row.department),
  };
}

/** "8" and "grade 8" are both the class the students actually sit in. */
const normalizeClass = (raw: string) => {
  const value = clean(raw);
  if (/^\d+$/.test(value)) return `Grade ${value}`;
  const graded = value.match(/^grade\s*(\d+)$/i);
  return graded ? `Grade ${graded[1]}` : value;
};

const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() || "").join("") || "EF";

type TeacherClass = { className: string; sectionName: string; subjects: string[]; room: string; students: number };

/** Every class this teacher teaches, gathered from the same places the console gathers them. */
async function teacherClasses(staff: StaffRow | null, user: SessionUser): Promise<TeacherClass[]> {
  const found = new Map<string, TeacherClass>();
  const add = (classNameRaw: string, sectionNameRaw: string, subjectRaw = "", roomRaw = "") => {
    const className = normalizeClass(classNameRaw);
    const sectionName = clean(sectionNameRaw);
    if (!className) return;
    const key = `${className}|${sectionName}`;
    const entry = found.get(key) || { className, sectionName, subjects: [], room: "", students: 0 };
    const subject = clean(subjectRaw);
    if (subject && !entry.subjects.includes(subject)) entry.subjects.push(subject);
    if (roomRaw && !entry.room) entry.room = clean(roomRaw);
    found.set(key, entry);
  };

  if (staff) {
    const assignments = await query<Row>(
      "SELECT class_name, section_name, subject_name FROM staff_teaching_assignments WHERE staff_id = ? AND active = 1",
      [staff.id],
    );
    for (const row of assignments) add(text(row.class_name), text(row.section_name), text(row.subject_name));

    const managed = await query<Row>(
      `SELECT c.name AS class_name, s.name AS section_name
         FROM section_management sm
         JOIN sections s ON s.id = sm.section_id
         JOIN classes c ON c.id = s.class_id
        WHERE sm.teacher_staff_id = ?`,
      [staff.id],
    );
    for (const row of managed) add(text(row.class_name), text(row.section_name));

    // The timetable is a schedule, not an assignment: it may only fill in
    // room/subject detail for a class the teacher is actually assigned to,
    // and it becomes the class list itself only when the teacher has no
    // assignment rows at all. Otherwise a stray published period would
    // invent classes (and a class picker) the office never assigned.
    const taught = await query<Row>(
      `SELECT DISTINCT v.class_name, v.section_name, e.subject_name, e.room
         FROM timetable_entries e
         JOIN timetable_versions v ON v.id = e.version_id
        WHERE LOWER(e.teacher_name) = LOWER(?) AND v.status = 'Published'`,
      [staff.name],
    );
    const hasAssignment = found.size > 0;
    for (const row of taught) {
      const key = `${normalizeClass(text(row.class_name))}|${clean(text(row.section_name))}`;
      if (!hasAssignment || found.has(key)) {
        add(text(row.class_name), text(row.section_name), text(row.subject_name), text(row.room));
      }
    }
  } else if (user.role === "admin") {
    const sections = await query<Row>(
      `SELECT c.name AS class_name, s.name AS section_name FROM sections s JOIN classes c ON c.id = s.class_id
        WHERE s.status = 'Active' AND c.status = 'Active' ORDER BY c.id, s.name LIMIT 40`,
    );
    for (const row of sections) add(text(row.class_name), text(row.section_name));
  }

  const list = [...found.values()];
  // Students per class, so the busiest room is the one the phone opens on.
  const session = await currentSession();
  await Promise.all(list.map(async (entry) => {
    const rows = await query<Row>(
      `SELECT COUNT(*) AS n FROM students st
        LEFT JOIN student_enrollments e ON e.admission_no = st.admission_no AND e.session_name = ? AND e.status IN ('Active','Completed')
       WHERE st.status IN ('Active','On Leave')
         AND COALESCE(e.class_name, st.grade) = ? AND COALESCE(e.section_name, st.section) = ?
         AND (e.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM student_enrollments any_e WHERE any_e.admission_no = st.admission_no))`,
      [session, entry.className, entry.sectionName],
    );
    entry.students = num(rows[0]?.n);
  }));
  list.sort((a, b) => b.students - a.students || a.className.localeCompare(b.className));
  return list;
}

async function currentSession(): Promise<string> {
  const rows = await query<Row>("SELECT name FROM academic_years WHERE status = 'Active' ORDER BY id DESC LIMIT 1");
  return text(rows[0]?.name);
}

type RosterStudent = { id: number; admissionNo: string; name: string; roll: string; cardId: string };

async function rosterOf(className: string, sectionName: string): Promise<RosterStudent[]> {
  const session = await currentSession();
  const rows = await query<Row>(
    `SELECT st.id, st.admission_no, st.full_name, COALESCE(e.roll_number, st.roll_number) AS roll,
            COALESCE((SELECT c.card_id FROM student_card_credentials c
                       WHERE c.admission_no = st.admission_no AND c.status = 'Active'
                       ORDER BY c.issued_at DESC LIMIT 1), '') AS card_id
       FROM students st
       LEFT JOIN student_enrollments e ON e.admission_no = st.admission_no AND e.session_name = ? AND e.status IN ('Active','Completed')
      WHERE st.status IN ('Active','On Leave')
        AND COALESCE(e.class_name, st.grade) = ? AND COALESCE(e.section_name, st.section) = ?
        AND (e.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM student_enrollments any_e WHERE any_e.admission_no = st.admission_no))
      ORDER BY CAST(COALESCE(e.roll_number, st.roll_number) AS UNSIGNED), st.full_name, st.id`,
    [session, className, sectionName],
  );
  return rows.map((row) => ({
    id: num(row.id),
    admissionNo: text(row.admission_no),
    name: text(row.full_name),
    roll: text(row.roll),
    cardId: text(row.card_id),
  }));
}

/** Morning-session marks for one class on one day, by student id. */
async function attendanceOf(className: string, sectionName: string, date: string) {
  const rows = await query<Row>(
    `SELECT ar.person_id, ar.status
       FROM attendance_records ar
       JOIN attendance_units au ON au.id = ar.unit_id
      WHERE au.person_type = 'Student' AND au.unit_date = ? AND au.unit_no = 1
        AND au.class_name = ? AND au.section_name = ?`,
    [date, className, sectionName],
  );
  const byStudent = new Map<number, string>();
  for (const row of rows) byStudent.set(num(row.person_id), text(row.status) || "Unmarked");
  return byStudent;
}

async function checkInToday(staff: StaffRow | null) {
  if (!staff) return null;
  const rows = await query<Row>(
    "SELECT status, check_in, check_out, break_minutes FROM staff_manual_attendance_log WHERE staff_id = ? AND attendance_date = ? ORDER BY id DESC LIMIT 1",
    [staff.id, todayKey()],
  );
  const row = rows[0];
  if (!row) return null;
  const clockOf = (value: unknown) => {
    const raw = text(value);
    if (!raw) return "";
    const [h = "", m = ""] = raw.split(":");
    const hour = Number(h);
    if (!Number.isFinite(hour)) return raw;
    const suffix = hour >= 12 ? "PM" : "AM";
    const twelve = hour % 12 || 12;
    return `${twelve}:${String(m || "00").padStart(2, "0")} ${suffix}`;
  };
  return {
    status: text(row.status),
    checkIn: clockOf(row.check_in),
    checkOut: clockOf(row.check_out),
    breakMinutes: num(row.break_minutes),
    ...(await breakSummary(db, staff.id, todayKey())),
  };
}

async function periodsToday(staff: StaffRow | null) {
  if (!staff) return [];
  const rows = await query<Row>(
    `SELECT e.subject_name, e.room, e.start_time, e.end_time, v.class_name, v.section_name
       FROM timetable_entries e
       JOIN timetable_versions v ON v.id = e.version_id
      WHERE LOWER(e.teacher_name) = LOWER(?) AND v.status = 'Published' AND e.weekday = ?
      ORDER BY e.period_no`,
    [staff.name, weekdayOf()],
  );
  const clockOf = (value: unknown) => {
    const raw = text(value).slice(0, 5);
    const [h = "", m = ""] = raw.split(":");
    const hour = Number(h);
    if (!Number.isFinite(hour)) return raw;
    const suffix = hour >= 12 ? "PM" : "AM";
    return `${hour % 12 || 12}:${m} ${suffix}`;
  };
  return rows.map((row) => ({
    subject: text(row.subject_name),
    room: text(row.room),
    className: text(row.class_name),
    sectionName: text(row.section_name),
    start: clockOf(row.start_time),
    startRaw: text(row.start_time).slice(0, 5),
    end: clockOf(row.end_time),
  }));
}

async function upcomingEvents() {
  const rows = await query<Row>(
    `SELECT id, title, event_type, starts_on, ends_on, location
       FROM academic_events
      WHERE status = 'Published' AND starts_on >= DATE_SUB(?, INTERVAL 1 DAY)
      ORDER BY starts_on ASC LIMIT 8`,
    [todayKey()],
  );
  return rows.map((row) => ({
    id: num(row.id),
    title: text(row.title),
    type: text(row.event_type),
    date: pktDay(row.starts_on),
    endDate: pktDay(row.ends_on),
    location: text(row.location),
  }));
}

/* ------------------------------------------------------------------ views */

async function profileOf(staff: StaffRow | null, user: SessionUser) {
  return {
    id: user.id,
    name: staff?.name || user.name,
    email: user.email,
    role: user.role,
    initials: initialsOf(staff?.name || user.name),
    staffId: staff?.id || 0,
    employeeId: staff?.employeeId || "",
    designation: staff?.designation || "Teacher",
    campus: staff?.campus || "Main Campus",
    department: staff?.department || "",
  };
}

async function homeView(staff: StaffRow | null, user: SessionUser, params: URLSearchParams) {
  const classes = await teacherClasses(staff, user);
  const wantedClass = clean(params.get("className"));
  const wantedSection = clean(params.get("sectionName"));
  const selected = classes.find((entry) => entry.className === wantedClass && (!wantedSection || entry.sectionName === wantedSection))
    || classes[0]
    || { className: "", sectionName: "", subjects: [], room: "", students: 0 };
  const roster = selected.className ? await rosterOf(selected.className, selected.sectionName) : [];
  const marks = selected.className ? await attendanceOf(selected.className, selected.sectionName, todayKey()) : new Map<number, string>();
  const present = roster.filter((student) => marks.get(student.id) === "Present" || marks.get(student.id) === "Late").length;
  const periods = await periodsToday(staff);
  const nowRaw = timeFmt.format(new Date());
  const upNext = periods.find((period) => period.startRaw >= nowRaw) || null;
  const events = await upcomingEvents();
  // Notice board entries for staff, plus the newest admissions school-wide.
  const notices: { id: number; title: string; body: string; category: string; priority: string; publishedAt: string }[] = [];
  try {
    const rows = await query<Row>(
      `SELECT id, title, body, category, priority,
              DATE_FORMAT(published_at, '%d %b %Y') AS published_at
         FROM school_notices
        WHERE status = 'Published'
          AND audience IN ('Staff', 'Everyone')
          AND (campus = ? OR campus = 'All Campuses')
          AND (expires_on IS NULL OR expires_on >= CURDATE())
        ORDER BY published_at DESC, id DESC LIMIT 5`,
      [staff?.campus || "Main Campus"],
    );
    for (const row of rows) {
      notices.push({
        id: num(row.id),
        title: text(row.title),
        body: text(row.body),
        category: text(row.category),
        priority: text(row.priority),
        publishedAt: text(row.published_at),
      });
    }
  } catch { notices.length = 0; }
  const latestAdmissions: { id: number; name: string; admissionNo: string; className: string; sectionName: string }[] = [];
  try {
    const rows = await query<Row>(
      `SELECT st.id, st.admission_no, st.full_name,
              COALESCE(e.class_name, st.grade) AS class_name,
              COALESCE(e.section_name, st.section) AS section_name
         FROM students st
         LEFT JOIN student_enrollments e ON e.admission_no = st.admission_no AND e.session_name = ? AND e.status IN ('Active','Completed')
        WHERE st.status IN ('Active','On Leave')
        ORDER BY st.id DESC LIMIT 3`,
      [await currentSession()],
    );
    for (const row of rows) {
      latestAdmissions.push({
        id: num(row.id),
        name: text(row.full_name),
        admissionNo: text(row.admission_no),
        className: text(row.class_name),
        sectionName: text(row.section_name),
      });
    }
  } catch { latestAdmissions.length = 0; }
  return {
    profile: await profileOf(staff, user),
    classes,
    selected,
    greeting: (() => {
      const hourText = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Karachi" }).format(new Date());
      const hour = Number(hourText);
      return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    })(),
    checkIn: await checkInToday(staff),
    periodsToday: periods.length,
    upNext,
    students: roster,
    attendance: { present, total: roster.length, pending: roster.length - present },
    upcomingCount: events.length,
    today: todayKey(),
    notices,
    latestAdmissions,
  };
}

async function attendanceView(staff: StaffRow | null, user: SessionUser, params: URLSearchParams) {
  const classes = await teacherClasses(staff, user);
  const date = clean(params.get("date")) || todayKey();
  const wantedClass = clean(params.get("className"));
  const wantedSection = clean(params.get("sectionName"));
  const selected = classes.find((entry) => entry.className === wantedClass && (!wantedSection || entry.sectionName === wantedSection))
    || classes[0]
    || { className: "", sectionName: "", subjects: [], room: "", students: 0 };
  const roster = selected.className ? await rosterOf(selected.className, selected.sectionName) : [];
  const marks = selected.className ? await attendanceOf(selected.className, selected.sectionName, date) : new Map<number, string>();
  const students = roster.map((student) => ({ ...student, status: marks.get(student.id) || "Unmarked" }));
  const tally = { present: 0, absent: 0, late: 0, leave: 0, pending: 0 };
  for (const student of students) {
    if (student.status === "Present") tally.present += 1;
    else if (student.status === "Absent") tally.absent += 1;
    else if (student.status === "Late") tally.late += 1;
    else if (student.status === "Approved Leave" || student.status === "Half Day") tally.leave += 1;
    else tally.pending += 1;
  }
  return { classes, selected, date, students, tally, total: students.length };
}

/**
 * Class student list with each student's profile facts: guardian contact,
 * birthday and gender from the student record, today's attendance and
 * this month's attendance ratio, and fee dues/balance from the same
 * invoices the office bills. Scoped to the teacher's own classes.
 */
async function studentsView(staff: StaffRow | null, user: SessionUser, params: URLSearchParams) {
  const classes = await teacherClasses(staff, user);
  const wantedClass = clean(params.get("className"));
  const wantedSection = clean(params.get("sectionName"));
  const selected = classes.find((entry) => entry.className === wantedClass && (!wantedSection || entry.sectionName === wantedSection))
    || classes[0]
    || { className: "", sectionName: "", subjects: [], room: "", students: 0 };
  const today = todayKey();
  const roster = selected.className ? await rosterOf(selected.className, selected.sectionName) : [];
  const ids = roster.map((student) => student.id);
  const admissionNos = roster.map((student) => student.admissionNo);
  const placeholders = (list: unknown[]) => list.map(() => "?").join(",");

  const details = new Map<number, Row>();
  if (ids.length) {
    const rows = await query<Row>(
      `SELECT id, father_name, guardian_name, guardian_mobile, gender, date_of_birth,
              blood_group, campus, status, admission_date, family_code
         FROM students WHERE id IN (${placeholders(ids)})`,
      ids,
    );
    for (const row of rows) details.set(num(row.id), row);
  }
  const todayMarks = selected.className ? await attendanceOf(selected.className, selected.sectionName, today) : new Map<number, string>();

  const monthTotals = new Map<number, { attended: number; marked: number }>();
  if (ids.length) {
    try {
      const monthStart = `${today.slice(0, 8)}01`;
      const rows = await query<Row>(
        `SELECT ar.person_id AS pid, COUNT(*) AS marked,
                SUM(ar.status IN ('Present','Late','Approved Leave','Half Day')) AS attended
           FROM attendance_records ar JOIN attendance_units au ON au.id = ar.unit_id
          WHERE au.person_type = 'Student' AND au.unit_date >= ? AND au.unit_date <= ? AND ar.person_id IN (${placeholders(ids)})
          GROUP BY ar.person_id`,
        [monthStart, today, ...ids],
      );
      for (const row of rows) monthTotals.set(num(row.pid), { attended: num(row.attended), marked: num(row.marked) });
    } catch { /* attendance ratio is a nicety; the rest of the profile still stands */ }
  }

  const fees = new Map<string, { dues: number; balance: number }>();
  if (admissionNos.length) {
    try {
      const rows = await query<Row>(
        `SELECT admission_no,
                SUM(GREATEST(total - paid_amount, 0)) AS balance,
                SUM(CASE WHEN due_date < ? THEN GREATEST(total - paid_amount, 0) ELSE 0 END) AS dues
           FROM fee_invoices
          WHERE admission_no IN (${placeholders(admissionNos)}) AND status IN ('Issued','Partially Paid','Overdue')
          GROUP BY admission_no`,
        [today, ...admissionNos],
      );
      for (const row of rows) fees.set(text(row.admission_no), { dues: num(row.dues), balance: num(row.balance) });
    } catch { /* no fee rows should never break the student list */ }
  }

  return {
    classes,
    selected,
    today,
    session: (await currentSession()) || "2026 - 2027",
    students: roster.map((student) => {
      const detail = details.get(student.id) || {};
      const month = monthTotals.get(student.id);
      const fee = fees.get(student.admissionNo);
      return {
        ...student,
        fatherName: text(detail.father_name),
        guardianName: text(detail.guardian_name),
        guardianMobile: text(detail.guardian_mobile),
        gender: text(detail.gender),
        dob: detail.date_of_birth ? pktDay(detail.date_of_birth) : "",
        bloodGroup: text(detail.blood_group),
        campus: text(detail.campus),
        status: text(detail.status) || "Active",
        admissionDate: detail.admission_date ? pktDay(detail.admission_date) : "",
        familyCode: text(detail.family_code),
        attendanceToday: todayMarks.get(student.id) || "Unmarked",
        attendanceAttended: month?.attended ?? 0,
        attendanceMarked: month?.marked ?? 0,
        attendancePct: month && month.marked > 0 ? Math.round((month.attended / month.marked) * 100) : null,
        dues: fee?.dues ?? 0,
        balance: fee?.balance ?? 0,
      };
    }),
  };
}

/* Teacher remarks (mobile): queue + per-student detail over the same
 * test_remarks / exam_remarks tables the web console uses. Scope is the
 * teacher's own classes (class + any section); a teacher only ever sees
 * their own remark as `mine`, other teachers' rows stay read-only peers. */

type RemarkQueueItem = {
  kind: "test" | "exam";
  id: number;
  name: string;
  refNo: string;
  className: string;
  sectionName: string;
  subjectName: string;
  date: string;
  status: string;
  parentVisible: boolean;
  studentsTotal: number;
  mine: { draft: number; submitted: number; approved: number };
  peers: number;
};

type StudentRemarkRow = {
  studentId: number;
  admissionNo: string;
  name: string;
  roll: string;
  mine: {
    classRemarks: string;
    strengths: string;
    improvements: string;
    internalNotes: string;
    status: string;
    reviewNote: string;
  } | null;
  peers: {
    teacherName: string;
    subjectName: string;
    status: string;
    classRemarks: string;
    strengths: string;
    improvements: string;
  }[];
};

/** Published-family statuses, as the web remarks routes turn parent visibility on. */
const REMARK_PARENT_VISIBLE_STATUS = ["Published", "Locked"];

/**
 * ONE parentVisible definition for BOTH endpoints and BOTH kinds (R9):
 * status IN ('Published','Locked') AND approved-remark count for the source > 0.
 * The web exam route defines no parentVisible predicate, so the exam kind uses
 * this same shape as a documented controller-approved extension mirroring the
 * web test listing gate (not the web test detail's status-only variant).
 */
const remarkParentVisible = (status: string, approvedCount: number) =>
  REMARK_PARENT_VISIBLE_STATUS.includes(status) && approvedCount > 0;

const remarkSectionsOf = (row: Row) => text(row.section_names).split(",").map((value) => value.trim()).filter(Boolean);

/** A test/exam is in scope when its class matches a taught class and any of its sections is taught. */
function remarkInScope(classes: TeacherClass[], classNameRaw: string, sectionNames: string[]) {
  const className = normalizeClass(classNameRaw);
  return classes.some((entry) => entry.className === className && (!sectionNames.length || sectionNames.includes(entry.sectionName)));
}

/**
 * Sections whose rosters make up a test/exam (R10): source sections ∩ the
 * sections this teacher actually teaches for that class; when the source
 * names no sections, the teacher's sections for that class.
 */
function remarkRosterSections(classes: TeacherClass[], classNameRaw: string, sectionNames: string[]) {
  const className = normalizeClass(classNameRaw);
  const taught = classes.filter((entry) => entry.className === className).map((entry) => entry.sectionName);
  if (!sectionNames.length) return taught;
  return sectionNames.filter((sectionName) => taught.includes(sectionName));
}

async function remarksView(staff: StaffRow | null, user: SessionUser) {
  const classes = await teacherClasses(staff, user);
  const [tests, exams] = await Promise.all([
    query<Row>(
      `SELECT id, test_no, name, class_name, section_names, subject_name, assessment_date, status
         FROM tests WHERE is_archived = 0 AND status IN ('Marks Open','Under Review','Approved','Published','Locked') ORDER BY assessment_date DESC, id DESC LIMIT 200`,
    ),
    query<Row>(
      `SELECT id, exam_no, name, class_name, section_names, subject_name, assessment_date, status
         FROM exams WHERE is_archived = 0 AND status IN ('Marks Open','Under Review','Approved','Published','Locked') ORDER BY assessment_date DESC, id DESC LIMIT 200`,
    ),
  ]);

  const items: RemarkQueueItem[] = [];
  const addItem = async (kind: "test" | "exam", row: Row) => {
    const className = normalizeClass(text(row.class_name));
    const sectionNames = remarkSectionsOf(row);
    const rosterSections = remarkRosterSections(classes, className, sectionNames);
    const seen = new Set<number>();
    let studentsTotal = 0;
    for (const sectionName of rosterSections) {
      for (const student of await rosterOf(className, sectionName)) {
        if (!seen.has(student.id)) { seen.add(student.id); studentsTotal += 1; }
      }
    }
    // One grouped count per source: my rows by status, every other
    // teacher's rows as peers, and the approved total the web listing
    // gates parent visibility on. A missing remark row simply counts 0.
    const mine = { draft: 0, submitted: 0, approved: 0 };
    let peers = 0;
    let approvedTotal = 0;
    try {
      const countRows = await query<Row>(
        kind === "test"
          ? "SELECT status, entered_by_id, COUNT(*) AS n FROM test_remarks WHERE test_id = ? GROUP BY status, entered_by_id"
          : "SELECT status, entered_by_id, COUNT(*) AS n FROM exam_remarks WHERE exam_id = ? GROUP BY status, entered_by_id",
        [num(row.id)],
      );
      for (const countRow of countRows) {
        const n = num(countRow.n);
        const status = text(countRow.status);
        if (status === "Approved") approvedTotal += n;
        if (num(countRow.entered_by_id) === user.id) {
          if (status === "Draft") mine.draft += n;
          else if (status === "Submitted") mine.submitted += n;
          else if (status === "Approved") mine.approved += n;
        } else {
          peers += n;
        }
      }
    } catch { /* no remark rows yet for this source */ }
    const status = text(row.status);
    items.push({
      kind,
      id: num(row.id),
      name: text(row.name),
      refNo: text(kind === "test" ? row.test_no : row.exam_no),
      className,
      sectionName: rosterSections[0] || "",
      subjectName: text(row.subject_name),
      date: pktDay(row.assessment_date),
      status,
      // R9: the single shared gate (see remarkParentVisible) — same for
      // queue and detail, for tests and exams alike.
      parentVisible: remarkParentVisible(status, approvedTotal),
      studentsTotal,
      mine,
      peers,
    });
  };
  for (const row of tests) {
    if (remarkInScope(classes, text(row.class_name), remarkSectionsOf(row))) await addItem("test", row);
  }
  for (const row of exams) {
    if (remarkInScope(classes, text(row.class_name), remarkSectionsOf(row))) await addItem("exam", row);
  }
  items.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const toWriteOf = (item: RemarkQueueItem) =>
    Math.max(0, item.studentsTotal - (item.mine.draft + item.mine.submitted + item.mine.approved));
  return {
    summary: {
      toWrite: items.reduce((total, item) => total + toWriteOf(item), 0),
      inReview: items.reduce((total, item) => total + item.mine.submitted, 0),
      parentVisible: items.filter((item) => item.parentVisible).length,
      total: items.length,
    },
    items,
  };
}

async function remarkDetailView(staff: StaffRow | null, user: SessionUser, params: URLSearchParams) {
  const kind = clean(params.get("kind"));
  if (kind !== "test" && kind !== "exam") return json({ error: "Choose a valid remarks kind." }, 400);
  const noun = kind === "test" ? "test" : "exam";
  const id = num(params.get("id"));
  if (!id) return json({ error: `That ${noun} no longer exists.` }, 404);
  const classes = await teacherClasses(staff, user);
  const [row] = await query<Row>(
    kind === "test"
      ? "SELECT id, test_no, name, class_name, section_names, subject_name, assessment_date, status FROM tests WHERE id = ? AND is_archived = 0 LIMIT 1"
      : "SELECT id, exam_no, name, class_name, section_names, subject_name, assessment_date, status FROM exams WHERE id = ? AND is_archived = 0 LIMIT 1",
    [id],
  );
  if (!row) return json({ error: `That ${noun} no longer exists.` }, 404);
  const className = normalizeClass(text(row.class_name));
  const sectionNames = remarkSectionsOf(row);
  if (!remarkInScope(classes, className, sectionNames)) {
    return json({ error: `This ${noun} is not for any class you teach.` }, 403);
  }
  const rosterSections = remarkRosterSections(classes, className, sectionNames);
  const seen = new Set<number>();
  const roster: RosterStudent[] = [];
  for (const sectionName of rosterSections) {
    for (const student of await rosterOf(className, sectionName)) {
      if (!seen.has(student.id)) { seen.add(student.id); roster.push(student); }
    }
  }
  let remarkRows: Row[] = [];
  try {
    remarkRows = await query<Row>(
      kind === "test"
        ? "SELECT student_id, subject_name, class_remarks, strengths, improvements, status, entered_by, entered_by_id FROM test_remarks WHERE test_id = ? ORDER BY id"
        : "SELECT student_id, class_remarks, strengths, improvements, internal_notes, status, entered_by, entered_by_id, review_note FROM exam_remarks WHERE exam_id = ? ORDER BY id",
      [id],
    );
  } catch { remarkRows = []; }
  const byStudent = new Map<number, Row[]>();
  for (const remarkRow of remarkRows) {
    const studentId = num(remarkRow.student_id);
    const group = byStudent.get(studentId) || [];
    group.push(remarkRow);
    byStudent.set(studentId, group);
  }
  const subjectName = text(row.subject_name);
  const status = text(row.status);
  const students: StudentRemarkRow[] = roster.map((student) => {
    const group = byStudent.get(student.id) || [];
    const mineRow = group.find((entry) => num(entry.entered_by_id) === user.id) || null;
    return {
      studentId: student.id,
      admissionNo: student.admissionNo,
      name: student.name,
      roll: student.roll,
      mine: mineRow ? {
        classRemarks: text(mineRow.class_remarks),
        strengths: text(mineRow.strengths),
        improvements: text(mineRow.improvements),
        internalNotes: text(mineRow.internal_notes),
        status: text(mineRow.status),
        reviewNote: text(mineRow.review_note),
      } : null,
      // R12: peers are Approved rows only (web parity), with content fields.
      peers: group
        .filter((entry) => num(entry.entered_by_id) !== user.id && text(entry.status) === "Approved")
        .map((entry) => ({
          teacherName: text(entry.entered_by),
          subjectName: text(entry.subject_name) || subjectName,
          status: text(entry.status),
          classRemarks: text(entry.class_remarks),
          strengths: text(entry.strengths),
          improvements: text(entry.improvements),
        })),
    };
  });
  return json({
    kind,
    id: num(row.id),
    name: text(row.name),
    refNo: text(kind === "test" ? row.test_no : row.exam_no),
    className,
    sectionNames: rosterSections,
    subjectName,
    date: pktDay(row.assessment_date),
    status,
    // R9: same single gate as the queue — Published/Locked AND at least
    // one approved remark for this source (counted from remarkRows).
    parentVisible: remarkParentVisible(status, remarkRows.filter((entry) => text(entry.status) === "Approved").length),
    students,
  });
}

async function diaryView(staff: StaffRow | null, user: SessionUser) {
  const classes = await teacherClasses(staff, user);
  const subjects = await query<Row>("SELECT name FROM subjects WHERE status = 'Active' ORDER BY id");
  const rows = await query<Row>(
    `SELECT id, diary_no, diary_date, class_name, section_name, subject_name, topic, homework, due_date, status, published_at
       FROM homework_diaries
      WHERE created_by_id = ? OR (class_name = ? AND section_name = ?)
      ORDER BY diary_date DESC, id DESC LIMIT 40`,
    [user.id, classes[0]?.className || "", classes[0]?.sectionName || ""],
  );
  const todays = rows.filter((row) => pktDay(row.diary_date) === todayKey()).length;
  return {
    classes,
    subjects: subjects.map((row) => text(row.name)),
    today: todayKey(),
    todaysCount: todays,
    diaries: rows.map((row) => ({
      id: num(row.id),
      diaryNo: text(row.diary_no),
      diaryDate: pktDay(row.diary_date),
      className: text(row.class_name),
      sectionName: text(row.section_name),
      subjectName: text(row.subject_name),
      topic: text(row.topic),
      homework: text(row.homework),
      dueDate: pktDay(row.due_date),
      status: text(row.status),
      publishedAt: row.published_at instanceof Date ? row.published_at.toISOString() : text(row.published_at),
    })),
  };
}

async function marksView(staff: StaffRow | null, user: SessionUser, params: URLSearchParams) {
  const classes = await teacherClasses(staff, user);
  const mine = classes.flatMap((entry) => entry.subjects.map((subject) => subject.toLowerCase()));
  const exams = await query<Row>(
    `SELECT id, name, exam_type, class_name, section_names, subject_name, max_marks, pass_marks, assessment_date, status, coordinator, created_by_id
       FROM exams WHERE is_archived = 0 ORDER BY assessment_date DESC, id DESC LIMIT 40`,
  );
  const visible = exams.filter((exam) => {
    if (user.role === "admin") return true;
    if (num(exam.created_by_id) === user.id) return true;
    if (staff && text(exam.coordinator).toLowerCase() === staff.name.split(/\s+/)[0]?.toLowerCase()) return true;
    const examClass = normalizeClass(text(exam.class_name));
    if (classes.some((entry) => entry.className === examClass)) return true;
    const subject = text(exam.subject_name).toLowerCase();
    return mine.some((own) => subject.includes(own) || own.includes(subject));
  });
  const wanted = num(params.get("examId"));
  const exam = visible.find((row) => num(row.id) === wanted) || visible[0];
  let roster: { id: number; admissionNo: string; name: string; roll: string; obtained: number | null; strengths: string; improvements: string; classRemarks: string }[] = [];
  if (exam) {
    const sectionName = text(exam.section_names).split(",")[0]?.trim() || "";
    const students = await rosterOf(normalizeClass(text(exam.class_name)), sectionName);
    const [markRows, remarkRows] = await Promise.all([
      query<Row>("SELECT student_id, obtained FROM exam_marks WHERE exam_id = ?", [num(exam.id)]),
      query<Row>("SELECT student_id, strengths, improvements, class_remarks FROM exam_remarks WHERE exam_id = ?", [num(exam.id)]),
    ]);
    const marks = new Map(markRows.map((row) => [num(row.student_id), row.obtained === null || row.obtained === undefined ? null : num(row.obtained)]));
    const remarks = new Map(remarkRows.map((row) => [num(row.student_id), row]));
    roster = students.map((student) => ({
      ...student,
      obtained: marks.get(student.id) ?? null,
      strengths: text(remarks.get(student.id)?.strengths),
      improvements: text(remarks.get(student.id)?.improvements),
      classRemarks: text(remarks.get(student.id)?.class_remarks),
    }));
  }
  return {
    session: (await currentSession()) || "2026 - 2027",
    exams: visible.map((row) => ({
      id: num(row.id),
      name: text(row.name),
      type: text(row.exam_type),
      className: text(row.class_name),
      sectionName: text(row.section_names).split(",")[0]?.trim() || "",
      subject: text(row.subject_name),
      maxMarks: num(row.max_marks),
      passMarks: num(row.pass_marks),
      date: pktDay(row.assessment_date),
      status: text(row.status),
    })),
    exam: exam ? {
      id: num(exam.id),
      name: text(exam.name),
      subject: text(exam.subject_name),
      className: text(exam.class_name),
      sectionName: text(exam.section_names).split(",")[0]?.trim() || "",
      maxMarks: num(exam.max_marks),
      passMarks: num(exam.pass_marks),
      status: text(exam.status),
    } : null,
    roster,
  };
}

async function planView(staff: StaffRow | null, user: SessionUser) {
  const [periods, events, session] = await Promise.all([periodsToday(staff), upcomingEvents(), currentSession()]);
  return {
    today: todayKey(),
    weekday: weekdayOf(),
    session: session || "2026 - 2027",
    checkIn: await checkInToday(staff),
    profile: await profileOf(staff, user),
    periods,
    events,
    holidays: events.filter((event) => /holiday/i.test(event.type)),
  };
}

async function selfAttendanceView(staff: StaffRow | null, params: URLSearchParams) {
  const month = clean(params.get("month")) || todayKey().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: "Choose a valid month." }, 400);
  if (!staff) return json({ month, rows: [] });
  const start = `${month}-01`;
  const [manual, scans, biometric] = await Promise.all([
    query<Row>(`SELECT attendance_date AS day, status, check_in, check_out, break_minutes, reason FROM staff_manual_attendance_log
      WHERE staff_id=? AND attendance_date>=? AND attendance_date<DATE_ADD(?,INTERVAL 1 MONTH) ORDER BY id`, [staff.id, start, start]),
    query<Row>(`SELECT DATE(scanned_at) AS day, MIN(CASE WHEN event_type='Arrival' THEN TIME(scanned_at) END) AS check_in,
      MAX(CASE WHEN event_type='Departure' THEN TIME(scanned_at) END) AS check_out FROM staff_barcode_attendance_events
      WHERE staff_id=? AND campus=? AND scanned_at>=? AND scanned_at<DATE_ADD(?,INTERVAL 1 MONTH) GROUP BY DATE(scanned_at)`, [staff.id, staff.campus, start, start]),
    query<Row>(`SELECT punch_date AS day, MIN(CASE WHEN direction='In' THEN TIME(punch_at) END) AS check_in,
      MAX(CASE WHEN direction='Out' THEN TIME(punch_at) END) AS check_out FROM attendance_punches
      WHERE person_type='Staff' AND person_id=? AND campus=? AND source='Biometric' AND quality='Accepted'
      AND punch_date>=? AND punch_date<DATE_ADD(?,INTERVAL 1 MONTH) GROUP BY punch_date`, [staff.id, staff.campus, start, start]),
  ]);
  const days = new Map<string, { date: string; status: string; checkIn: string; checkOut: string; note: string; breakMinutes: number }>();
  for (const row of [...scans, ...biometric]) {
    const date = pktDay(row.day);
    const previous = days.get(date);
    const ins = [previous?.checkIn, text(row.check_in).slice(0, 5)].filter(Boolean) as string[];
    const outs = [previous?.checkOut, text(row.check_out).slice(0, 5)].filter(Boolean) as string[];
    days.set(date, { date, status: "Present", checkIn: ins.sort()[0] || "", checkOut: outs.sort().at(-1) || "", note: "", breakMinutes: 0 });
  }
  for (const row of manual) {
    const date = pktDay(row.day);
    days.set(date, { date, status: text(row.status), checkIn: text(row.check_in).slice(0, 5), checkOut: text(row.check_out).slice(0, 5), note: text(row.reason), breakMinutes: num(row.break_minutes) });
  }
  return json({ month, rows: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)) });
}

async function salaryView(staff: StaffRow | null, user: SessionUser) {
  const empty = {
    profile: await profileOf(staff, user),
    latest: null,
    history: [] as Record<string, unknown>[],
  };
  if (!staff) return empty;
  const [lines, structure] = await Promise.all([
    query<Row>(
      `SELECT l.id, l.run_id, l.period, l.base_salary, l.allowances, l.overtime, l.attendance_deduction, l.loan_installment,
              l.manual_adjustment, l.arrears, l.gross, l.deductions, l.net, l.status, EXISTS(SELECT 1 FROM payslips ps WHERE ps.run_id=l.run_id AND ps.staff_id=l.staff_id) AS payslip_issued
         FROM payroll_lines l LEFT JOIN payroll_runs r ON r.id = l.run_id
        WHERE l.staff_id = ? ORDER BY l.period DESC, l.id DESC`,
      [staff.id],
    ),
    query<Row>("SELECT * FROM salary_structures WHERE staff_id = ? ORDER BY id DESC LIMIT 1", [staff.id]),
  ]);
  const counts = await query<Row>(
    "SELECT DATE_FORMAT(attendance_date, '%Y-%m') AS month, status, COUNT(*) AS n FROM staff_manual_attendance_log m WHERE staff_id=? AND id=(SELECT MAX(x.id) FROM staff_manual_attendance_log x WHERE x.staff_id=m.staff_id AND x.attendance_date=m.attendance_date) GROUP BY month,status",
    [staff.id],
  );
  const payments = await query<Row>("SELECT run_id, amount, payment_date, created_by FROM payroll_payments WHERE staff_id=? ORDER BY payment_date DESC,id DESC", [staff.id]);
  const allocationLines = await query<Row>(
    "SELECT l.id AS lineId,l.run_id AS runId,l.net,(SELECT COALESCE(SUM(p.amount),0) FROM payroll_payments p WHERE p.run_id=l.run_id AND p.staff_id=l.staff_id) AS individualPaid,(SELECT COALESCE(SUM(p.amount),0) FROM payroll_payments p WHERE p.run_id=l.run_id AND p.staff_id IS NULL) AS runPaid FROM payroll_lines l WHERE l.run_id IN (SELECT own.run_id FROM payroll_lines own WHERE own.staff_id=?) ORDER BY l.id",
    [staff.id],
  );
  const shares = bulkSalaryShares(allocationLines.map((l) => ({ lineId:num(l.lineId),runId:num(l.runId),net:text(l.net),individualPaid:text(l.individualPaid),runPaid:text(l.runPaid) })) as SalaryAllocationLine[]);
  const countOf = (period: unknown, status: string) => num(counts.find((row) => text(row.month) === text(period).slice(0,7) && row.status === status)?.n);
  const money = (row: Row) => ({
    id: num(row.id),
    period: text(row.period),
    totalPaid: payments.filter((p) => num(p.run_id) === num(row.run_id)).reduce((sum, p) => sum + num(p.amount), 0) + (shares.get(num(row.id)) || 0),
    payments: [...payments.filter((p) => num(p.run_id) === num(row.run_id)).map((p) => ({ amount: num(p.amount), date: pktDay(p.payment_date), paidBy: text(p.created_by) })), ...(shares.get(num(row.id)) ? [{ amount: shares.get(num(row.id)), date: "", paidBy: "School office (allocated payroll payment)" }] : [])],
    baseSalary: num(row.base_salary),
    allowances: num(row.allowances),
    overtime: num(row.overtime),
    attendanceDeduction: num(row.attendance_deduction),
    loanInstallment: num(row.loan_installment),
    manualAdjustment: num(row.manual_adjustment),
    arrears: num(row.arrears),
    gross: num(row.gross),
    deductions: num(row.deductions),
    net: num(row.net),
    status: text(row.status),
    payslipIssued: num(row.payslip_issued) === 1,
    presentDays: countOf(row.period, "Present"),
    lateDays: countOf(row.period, "Late"),
    absentDays: countOf(row.period, "Absent"),
  });
  return {
    profile: await profileOf(staff, user),
    latest: lines[0] ? money(lines[0]) : null,
    history: lines.map(money),
    structure: structure[0] || null,
  };
}

/* ----------------------------------------------------------------- writes */

async function saveAttendance(user: SessionUser, body: Record<string, unknown>) {
  const date = clean(body.date) || todayKey();
  const className = normalizeClass(clean(body.className));
  const sectionName = clean(body.sectionName);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !className || !rows.length) return json({ error: "Choose a class and mark the register first." }, 400);
  const roster = await rosterOf(className, sectionName);
  const byId = new Map(roster.map((student) => [student.id, student]));
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    for (const raw of rows) {
      const entry = raw as Record<string, unknown>;
      const student = byId.get(num(entry.studentId));
      const status = clean(entry.status);
      if (!student || !STATUSES.includes(status)) {
        await connection.rollback();
        return json({ error: "The register changed. Reload it and try again." }, 409);
      }
      const [units] = await connection.query(
        `SELECT id FROM attendance_units WHERE person_type='Student' AND person_id=? AND unit_date=? AND unit_no=1
          AND class_name=? AND section_name=? LIMIT 1 FOR UPDATE`,
        [student.id, date, className, sectionName],
      );
      let unitId = (units as { id: number }[])[0]?.id;
      if (!unitId) {
        const [created] = await connection.query(
          `INSERT INTO attendance_units
            (person_type,person_id,person_name,person_code,campus,class_name,section_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
           VALUES ('Student',?,?,?,?,?,?,?,1,'Morning','08:00:00','14:00:00',360)`,
          [student.id, student.name, student.admissionNo, "Main Campus", className, sectionName, date],
        );
        unitId = (created as { insertId: number }).insertId;
      }
      await connection.query(
        `INSERT INTO attendance_records
          (unit_id,person_type,person_id,person_name,person_code,campus,class_name,section_name,
           unit_date,unit_no,unit_label,status,source,source_detail,remark,is_finalized,finalized_at,finalized_by,marked_by)
         VALUES (?,'Student',?,?,?,?,?,?,?,1,'Morning',?,'Manual','Teacher app register',?,1,NOW(),?,?)
         ON DUPLICATE KEY UPDATE status=VALUES(status),source='Manual',source_detail=VALUES(source_detail),remark=VALUES(remark),
           is_finalized=1,finalized_at=NOW(),finalized_by=VALUES(finalized_by),marked_by=VALUES(marked_by)`,
        [unitId, student.id, student.name, student.admissionNo, "Main Campus", className, sectionName, date, status, "", user.name, user.name],
      );
    }
    await connection.commit();
    return json({ ok: true, saved: rows.length });
  } catch (error) {
    await connection.rollback();
    console.error("Teacher attendance save failed:", error);
    return json({ error: "The register could not be saved." }, 500);
  } finally {
    connection.release();
  }
}

async function publishDiary(user: SessionUser, body: Record<string, unknown>) {
  const diaryDate = clean(body.diaryDate) || todayKey();
  const className = normalizeClass(clean(body.className));
  const sectionName = clean(body.sectionName) || "A";
  const subjectName = clean(body.subjectName);
  const topic = clean(body.topic);
  const classwork = clean(body.classwork);
  const homework = clean(body.homework);
  const instructions = clean(body.instructions);
  const dueDate = clean(body.dueDate) || diaryDate;
  if (!className || !subjectName) return json({ error: "Choose the class and subject." }, 400);
  if (!topic || topic.length > 160) return json({ error: "Enter the topic (up to 160 characters)." }, 400);
  if (!homework || homework.length > 2000) return json({ error: "Enter the homework (up to 2000 characters)." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate < diaryDate) return json({ error: "The due date cannot be earlier than the diary date." }, 400);
  const [slot] = await query<Row>(
    "SELECT id FROM homework_diaries WHERE diary_date=? AND class_name=? AND section_name=? AND subject_name=?",
    [diaryDate, className, sectionName, subjectName],
  );
  if (slot) return json({ error: "A diary already exists for this class, section, subject and date." }, 409);
  const diaryNo = `HD-${diaryDate.slice(0, 4)}-${String(Date.now()).slice(-6)}`;
  const actor = user.name || user.email;
  const [result] = await db.query(
    `INSERT INTO homework_diaries
      (diary_no, diary_date, class_name, section_name, subject_name, topic, classwork, homework, due_date, instructions, attachment_name, status, published_at, created_by, created_by_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?,?)`,
    [diaryNo, diaryDate, className, sectionName, subjectName, topic, classwork, homework, dueDate, instructions, "", "Published", actor, user.id],
  );
  const diaryId = (result as { insertId: number }).insertId;
  await db.query(
    "INSERT INTO homework_diary_events (diary_id, event, actor, note) VALUES (?, 'Diary published to the student and parent feed', ?, 'From the teacher app')",
    [diaryId, actor],
  );
  return json({ ok: true, diaryId, diaryNo });
}

/**
 * Send one published diary entry to the parents of its class on WhatsApp.
 * Recipients are the roster guardians of that class (family-wise deduped,
 * opt-outs and missing mobiles kept as Skipped rows), stored in the same
 * wa_parent_* batches the web console uses. A row only becomes Sent when
 * the configured WhatsApp provider confirms acceptance; otherwise it
 * stays Queued with the real provider note — never faked as sent.
 */
async function sendDiaryWhatsApp(staff: StaffRow | null, user: SessionUser, body: Record<string, unknown>) {
  const select = async (sql: string, params?: unknown[]) => query<Row>(sql, (params ?? []) as (string | number | boolean | null)[]);
  const diaryId = num(body.diaryId);
  if (!diaryId) return json({ error: "Choose a diary entry to send to parents." }, 400);
  const [diary] = await query<Row>(
    `SELECT id, diary_no, class_name, section_name, subject_name, topic, homework, due_date, status, created_by_id
       FROM homework_diaries WHERE id = ? LIMIT 1`,
    [diaryId],
  );
  if (!diary) return json({ error: "That diary entry could not be found." }, 404);
  if (text(diary.status) !== "Published") return json({ error: "Publish the diary first — only published entries go to parents." }, 409);
  const className = normalizeClass(text(diary.class_name));
  const sectionName = text(diary.section_name);
  const classes = await teacherClasses(staff, user);
  const ownClass = classes.some((entry) => entry.className === className && (!sectionName || entry.sectionName === sectionName));
  if (!ownClass && num(diary.created_by_id) !== user.id && user.role !== "admin") {
    return json({ error: "This diary is not for any class you teach." }, 403);
  }
  const diaryNo = text(diary.diary_no);
  // The same diary must never reach a parent twice through WhatsApp.
  const [prior] = await query<Row>(
    `SELECT b.batch_no, SUM(m.status = 'Sent') AS sent FROM wa_parent_batches b
       JOIN wa_parent_messages m ON m.batch_id = b.id
      WHERE b.template_name = 'homework_diary' AND b.body LIKE ? GROUP BY b.id ORDER BY b.id DESC LIMIT 1`,
    [`%${diaryNo}%`],
  );
  if (prior && num(prior.sent) > 0) {
    return json({ error: "This diary has already been sent to parents on WhatsApp.", batchNo: text(prior.batch_no) }, 409);
  }

  const roster = await rosterOf(className, sectionName);
  if (!roster.length) return json({ error: "No students found in this class yet." }, 400);
  const ids = roster.map((student) => student.id);
  const placeholders = ids.map(() => "?").join(",");
  const contacts = await query<Row>(
    `SELECT id, father_name, guardian_mobile FROM students WHERE id IN (${placeholders})`,
    ids,
  );
  const contactById = new Map(contacts.map((row) => [num(row.id), row]));
  const optedOut = await optedOutMobiles(select);

  type Family = { studentId: number; guardianName: string; guardianMobile: string; children: string[]; status: "Eligible" | "Skipped"; reason: string };
  const families = new Map<string, Family>();
  for (const student of roster) {
    const contact = contactById.get(student.id);
    const mobile = text(contact?.guardian_mobile);
    const key = mobile || `student:${student.id}`;
    const existing = families.get(key);
    if (existing) { existing.children.push(student.name); continue; }
    let status: Family["status"] = "Eligible";
    let reason = "";
    if (!mobile) { status = "Skipped"; reason = "No guardian mobile on record"; }
    else if (optedOut.has(mobile)) { status = "Skipped"; reason = "Guardian opted out of messages"; }
    families.set(key, {
      studentId: student.id,
      guardianName: text(contact?.father_name) || "Guardian",
      guardianMobile: mobile,
      children: [student.name],
      status,
      reason,
    });
  }
  const recipients = [...families.values()];
  const eligible = recipients.filter((r) => r.status === "Eligible").length;
  if (eligible === 0) return json({ error: "No parents with a mobile number in this class yet — nothing to send on WhatsApp." }, 400);

  const classLabel = `${className} ${sectionName}`.trim();
  const dueRaw = pktDay(diary.due_date);
  const [dueYear, dueMonth, dueDay] = dueRaw.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dueLabel = dueYear && dueMonth && dueDay ? `${dueDay} ${months[dueMonth - 1]} ${dueYear}` : dueRaw;
  const homeworkText = text(diary.homework);
  const templateFor = (homework: string) =>
    `Homework Diary (${diaryNo})\nDear {{parent}}, today's homework for {{children}} (${classLabel}):\nSubject: ${text(diary.subject_name)}${text(diary.topic) ? `\nTopic: ${text(diary.topic)}` : ""}\nHomework: ${homework}\nDue date: ${dueLabel}`;
  const renderFor = (family: Family) => {
    const render = (raw: string) => raw
      .replaceAll("{{parent}}", family.guardianName)
      .replaceAll("{{child}}", family.children[0] ?? "")
      .replaceAll("{{children}}", family.children.join(", "))
      .replaceAll("{{class}}", classLabel);
    const overhead = render(templateFor("")).length;
    const allowance = Math.max(0, MARKSHEET_BODY_LIMIT - overhead);
    const homework = homeworkText.length <= allowance ? homeworkText : `${homeworkText.slice(0, Math.max(0, allowance - 1))}…`;
    return render(templateFor(homework)).slice(0, MARKSHEET_BODY_LIMIT);
  };

  const ch: MarksheetChannel = await waChannel(select);
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const [countRows] = await db.query("SELECT COUNT(*) AS n FROM wa_parent_batches WHERE batch_no LIKE ?", [`WAP-${stamp}-%`]);
  const batchNo = `WAP-${stamp}-${String(num((countRows as Row[])[0]?.n) + 1).padStart(3, "0")}`;
  const actor = user.name || user.email;
  const connection = await db.getConnection();
  let batchId: number;
  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO wa_parent_batches SET batch_no=?, campus=NULL, class_name=?, section_name=?, template_name='homework_diary', wa_template_name=NULL, body=?, delivery='Now', scheduled_for=NULL, recipient_count=?, provider=?, created_by=?`,
      [batchNo, className, sectionName || null, templateFor("{{homework}}"), recipients.length, ch.provider || null, actor],
    );
    batchId = Number((result as { insertId: number }).insertId);
    for (const recipient of recipients) {
      const skipped = recipient.status === "Skipped";
      const note = !skipped && !ch.ready ? waProviderNote(ch) : null;
      await connection.query(
        `INSERT INTO wa_parent_messages SET batch_id=?, student_id=?, guardian_name=?, guardian_mobile=?, children=?, rendered_body=?, status=?, skip_reason=?, error_text=?`,
        [batchId, recipient.studentId, recipient.guardianName, recipient.guardianMobile || null, recipient.children.join(", ").slice(0, 500), renderFor(recipient),
          skipped ? "Skipped" : "Queued", skipped ? recipient.reason : null, note],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("Teacher diary WhatsApp batch failed:", error);
    return json({ error: "The WhatsApp diary could not be saved." }, 500);
  } finally {
    connection.release();
  }

  let sent = 0;
  let failed = 0;
  if (ch.ready) {
    const [rows] = await db.query("SELECT id, guardian_mobile, rendered_body FROM wa_parent_messages WHERE batch_id = ? AND status = 'Queued'", [batchId]);
    for (const row of rows as Row[]) {
      const outcome = await relayWhatsAppMessageResult(ch, String(row.guardian_mobile), String(row.rendered_body), `wa-parent-${batchNo}-${row.id}`, "");
      if (!outcome.ok) {
        failed += 1;
        await db.query("UPDATE wa_parent_messages SET status='Failed', error_text=? WHERE id=?", [outcome.error.slice(0, 255), row.id]);
      } else {
        sent += 1;
        await db.query("UPDATE wa_parent_messages SET status='Sent', error_text=NULL, sent_at=NOW(), provider_ref=?, delivery_status='sent', delivery_at=NOW() WHERE id=?", [outcome.providerRef, row.id]);
      }
    }
    await db.query("UPDATE wa_parent_batches SET provider=? WHERE id=?", [ch.provider, batchId]);
  }
  const skippedCount = recipients.length - eligible;
  await db.query(
    "INSERT INTO homework_diary_events (diary_id, event, actor, note) VALUES (?, 'Diary sent to parents on WhatsApp', ?, ?)",
    [diaryId, actor, `Batch ${batchNo}: ${sent} sent, ${failed} failed, ${eligible - sent - failed} queued, ${skippedCount} skipped`],
  );
  return json({
    ok: true, batchNo, eligible, skipped: skippedCount, sent, failed,
    queued: eligible - sent - failed, provider: ch.provider, ready: ch.ready,
    note: ch.ready ? "" : waProviderNote(ch),
  });
}

async function saveMarks(user: SessionUser, body: Record<string, unknown>) {
  const examId = num(body.examId);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!examId || !rows.length) return json({ error: "Choose an exam and enter at least one mark." }, 400);
  const [exam] = await query<Row>("SELECT * FROM exams WHERE id = ? LIMIT 1", [examId]);
  if (!exam) return json({ error: "That exam could not be found." }, 404);
  // The subject teacher may enter marks while the exam is being prepared;
  // once the result is approved or published the numbers are locked.
  const status = text(exam.status);
  if (status === "Approved" || status === "Published" || status === "Locked") {
    return json({ error: "This result is declared — marks are locked." }, 409);
  }
  const wantsMax = body.maxMarks !== undefined && body.maxMarks !== null && body.maxMarks !== "" ? num(body.maxMarks) : null;
  const wantsPass = body.passMarks !== undefined && body.passMarks !== null && body.passMarks !== "" ? num(body.passMarks) : null;
  const maxMarks = wantsMax !== null && wantsMax > 0 ? wantsMax : num(exam.max_marks);
  const passMarks = wantsPass !== null && wantsPass >= 0 ? wantsPass : num(exam.pass_marks);
  if (maxMarks <= 0 || passMarks < 0 || passMarks > maxMarks) {
    return json({ error: "Maximum marks must be above 0, with pass marks inside that range." }, 400);
  }
  const sectionName = text(exam.section_names).split(",")[0]?.trim() || "";
  const roster = await rosterOf(normalizeClass(text(exam.class_name)), sectionName);
  const byId = new Set(roster.map((student) => student.id));
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if (wantsMax !== null || wantsPass !== null) {
      await connection.query("UPDATE exams SET max_marks = ?, pass_marks = ? WHERE id = ?", [maxMarks, passMarks, examId]);
    }
    for (const raw of rows) {
      const entry = raw as Record<string, unknown>;
      const studentId = num(entry.studentId);
      if (!byId.has(studentId)) {
        await connection.rollback();
        return json({ error: "The class list changed. Reload the exam and try again." }, 409);
      }
      const obtained = entry.obtained === null || entry.obtained === undefined || entry.obtained === "" ? null : num(entry.obtained);
      if (obtained !== null && (Number.isNaN(obtained) || obtained < 0 || obtained > maxMarks)) {
        await connection.rollback();
        return json({ error: `Marks must be between 0 and ${maxMarks}.` }, 400);
      }
      await connection.query(
        `INSERT INTO exam_marks (exam_id, student_id, obtained, entry_status, entered_by, entered_by_id)
         VALUES (?, ?, ?, NULL, ?, ?)
         ON DUPLICATE KEY UPDATE obtained=VALUES(obtained), entered_by=VALUES(entered_by), entered_by_id=VALUES(entered_by_id)`,
        [examId, studentId, obtained, user.name, user.id],
      );
    }
    await connection.query(
      "INSERT INTO exam_mark_submissions (exam_id, status, version) VALUES (?, 'Draft', 1) ON DUPLICATE KEY UPDATE exam_id=exam_id",
      [examId],
    );
    await connection.commit();
    return json({ ok: true, saved: rows.length });
  } catch (error) {
    await connection.rollback();
    console.error("Teacher marks save failed:", error);
    return json({ error: "The marks could not be saved." }, 500);
  } finally {
    connection.release();
  }
}

type RemarkKind = "test" | "exam";
type RemarkMode = "draft" | "submit";
type RemarkFields = { classRemarks: string; strengths: string; improvements: string; internalNotes: string };

type RemarkScope =
  | { error: ReturnType<typeof json> }
  | { row: Row; className: string; sectionNames: string[]; rosterSections: string[]; roster: RosterStudent[]; subjectName: string };

/**
 * Scope resolution for a remark write: the source test/exam must exist and
 * be for a class (and section) this teacher teaches — the same rule and
 * taught-section roster intersection the queue/detail views use, so a
 * student writable here is exactly a student shown there.
 */
async function remarkScope(user: SessionUser, staff: StaffRow | null, kind: RemarkKind, refId: number): Promise<RemarkScope> {
  const noun = kind === "test" ? "test" : "exam";
  const [row] = await query<Row>(
    kind === "test"
      ? "SELECT id, class_name, section_names, subject_name FROM tests WHERE id = ? AND is_archived = 0 LIMIT 1"
      : "SELECT id, class_name, section_names, subject_name FROM exams WHERE id = ? AND is_archived = 0 LIMIT 1",
    [refId],
  );
  if (!row) return { error: json({ error: `That ${noun} no longer exists.` }, 404) };
  const classes = await teacherClasses(staff, user);
  const className = normalizeClass(text(row.class_name));
  const sectionNames = remarkSectionsOf(row);
  if (!remarkInScope(classes, className, sectionNames)) {
    return { error: json({ error: `This ${noun} is not for any class you teach.` }, 403) };
  }
  const rosterSections = remarkRosterSections(classes, className, sectionNames);
  const seen = new Set<number>();
  const roster: RosterStudent[] = [];
  for (const sectionName of rosterSections) {
    for (const student of await rosterOf(className, sectionName)) {
      if (!seen.has(student.id)) { seen.add(student.id); roster.push(student); }
    }
  }
  return { row, className, sectionNames, rosterSections, roster, subjectName: text(row.subject_name) };
}

/**
 * Upsert the caller's own remark row plus its audit event, in one
 * transaction. Column lists mirror the web console writers so unique-key
 * behaviour matches exactly: test_remarks is unique per
 * (test, student, teacher) and clears the review stamps on save
 * (web for-particular-test), while exam_remarks is unique per
 * (exam, student) and its web writer updates the same field set
 * (web for-particular-exam, incl. internal_notes). A submit lands as
 * status='Submitted' in the same write.
 */
async function saveRemarkRow(kind: RemarkKind, refId: number, studentId: number, user: SessionUser, fields: RemarkFields, mode: RemarkMode): Promise<"Draft" | "Submitted" | { error: ReturnType<typeof json> }> {
  const status = mode === "submit" ? "Submitted" : "Draft";
  const actor = user.name;
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    // Lock + blank-submit guards run INSIDE the transaction (R15/R14),
    // in that order: scope/roster stay outside in saveRemark, but a
    // check here on stale state would let a concurrent write resurrect
    // a Submitted row back to Draft. SELECT ... FOR UPDATE on the
    // caller's row (test: own per-teacher row; exam: the sole
    // (exam, student) row) serializes writers on that row. A submit
    // needs a family-visible field; internalNotes alone never counts.
    const [existingRows] = await connection.query(
      kind === "test"
        ? "SELECT status FROM test_remarks WHERE test_id = ? AND student_id = ? AND entered_by_id = ? LIMIT 1 FOR UPDATE"
        : "SELECT status FROM exam_remarks WHERE exam_id = ? AND student_id = ? LIMIT 1 FOR UPDATE",
      kind === "test" ? [refId, studentId, user.id] : [refId, studentId],
    );
    const existing = (existingRows as Row[])[0];
    if (existing && ["Submitted", "Approved"].includes(text(existing.status))) {
      await connection.rollback();
      return { error: json({ error: "This remark is already with the office — it can only be changed from the web console." }, 409) };
    }
    if (mode === "submit" && !fields.classRemarks && !fields.strengths && !fields.improvements) {
      await connection.rollback();
      return { error: json({ error: "Write at least one remark field before submitting." }, 400) };
    }
    const [studentRows] = await connection.query("SELECT full_name FROM students WHERE id = ? LIMIT 1", [studentId]);
    const studentName = text((studentRows as Row[])[0]?.full_name);
    const event = mode === "submit" ? "Remark submitted for review" : "Remark saved as draft";
    if (kind === "test") {
      const [testRows] = await connection.query("SELECT subject_name FROM tests WHERE id = ? LIMIT 1", [refId]);
      const subjectName = text((testRows as Row[])[0]?.subject_name);
      await connection.query(
        `INSERT INTO test_remarks (test_id, student_id, subject_name, class_remarks, strengths, improvements, status, entered_by, entered_by_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE class_remarks = VALUES(class_remarks), strengths = VALUES(strengths), improvements = VALUES(improvements),
             status = VALUES(status), reviewed_by = '', reviewed_at = NULL, updated_at = NOW()`,
        [refId, studentId, subjectName, fields.classRemarks, fields.strengths, fields.improvements, status, actor, user.id],
      );
      await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [refId, event, actor, `${studentName} · ${subjectName}`.slice(0, 255)]);
    } else {
      await connection.query(
        `INSERT INTO exam_remarks (class_remarks, strengths, improvements, internal_notes, status, entered_by, entered_by_id, exam_id, student_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE class_remarks = VALUES(class_remarks), strengths = VALUES(strengths), improvements = VALUES(improvements), internal_notes = VALUES(internal_notes),
             status = VALUES(status), entered_by = VALUES(entered_by), entered_by_id = VALUES(entered_by_id), updated_at = NOW()`,
        [fields.classRemarks, fields.strengths, fields.improvements, fields.internalNotes, status, actor, user.id, refId, studentId],
      );
      await connection.query("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [refId, event, actor, studentName.slice(0, 255)]);
    }
    await connection.commit();
    return status;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function saveRemark(user: SessionUser, staff: StaffRow | null, body: Record<string, unknown>) {
  const kindRaw = clean(body.kind);
  const modeRaw = clean(body.mode);
  if (kindRaw && kindRaw !== "test" && kindRaw !== "exam") return json({ error: "Choose a valid remarks kind." }, 400);
  if (modeRaw && modeRaw !== "draft" && modeRaw !== "submit") return json({ error: "Choose a valid save mode." }, 400);
  // Legacy compat: the mobile Marks sheet sends {examId, studentId, ...}
  // with no kind/mode — that is an exam draft, exactly as before (but the
  // lock guard below now applies to it too).
  const kind: RemarkKind = kindRaw === "test" ? "test" : "exam";
  const mode: RemarkMode = modeRaw === "submit" ? "submit" : "draft";
  const noun = kind === "test" ? "test" : "exam";
  const refId = num(body.refId || body.examId);
  const studentId = num(body.studentId);
  if (!refId || !studentId) return json({ error: `Choose the ${noun} and the student.` }, 400);
  // Field caps mirror the web writers: test columns are varchar(500),
  // exam columns are text (the legacy app capped at 1,000).
  const limit = kind === "test" ? 500 : 1000;
  const fields: RemarkFields = {
    classRemarks: clean(body.classRemarks).slice(0, limit),
    strengths: clean(body.strengths).slice(0, limit),
    improvements: clean(body.improvements).slice(0, limit),
    internalNotes: clean(body.internalNotes).slice(0, limit),
  };
  // Guard order: scope → roster → lock → blank-submit.
  const scope = await remarkScope(user, staff, kind, refId);
  if ("error" in scope) return scope.error;
  if (!scope.roster.some((student) => student.id === studentId)) {
    return json({ error: "That student is not in this class." }, 400);
  }
  // Lock + blank-submit guards live inside saveRemarkRow's transaction
  // under SELECT ... FOR UPDATE (see there) — only scope/roster remain
  // as outside pre-checks, preserving the guard order/messages.
  const result = await saveRemarkRow(kind, refId, studentId, user, fields, mode);
  if (typeof result !== "string") return result.error;
  return json({ ok: true, status: result });
}

async function stampCheck(user: SessionUser, staff: StaffRow | null, kind: "check-in" | "check-out") {
  if (!staff) return json({ error: "No staff record is linked to this account." }, 404);
  const date = todayKey();
  const now = `${timeFmt.format(new Date())}:00`;
  const toSeconds = (clock: string) => {
    const [h = "0", m = "0", s = "0"] = clock.split(":");
    return Number(h) * 3600 + Number(m) * 60 + Number(s);
  };
  const shiftStart = 8 * 3600;
  const lateMinutes = kind === "check-in" ? Math.max(0, Math.floor((toSeconds(now) - shiftStart - 600) / 60)) : 0;
  let status = lateMinutes > 0 ? "Late" : "Present";
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM staff WHERE id=? FOR UPDATE",[staff.id]);
    const [logs] = await connection.query("SELECT id,check_in,check_out,status,break_minutes FROM staff_manual_attendance_log WHERE staff_id=? AND attendance_date=? ORDER BY id DESC LIMIT 1 FOR UPDATE",[staff.id,date]);
    const existing = (logs as Row[])[0];
    if (kind === "check-in" && existing?.check_in) throw new BreakConflict("You are already checked in today.");
    if (kind === "check-out" && (!existing?.check_in || existing.check_out)) throw new BreakConflict("Check-in is required, and you can check out only once.");
    if (kind === "check-out") {
      const summary = await breakSummary(connection,staff.id,date);
      if (summary.activeBreak) throw new BreakConflict("Tap Break Out to end your break before checking out.");
      status = text(existing.status) || "Present";
    }
    if (kind === "check-in") {
      await connection.query(
        `INSERT INTO staff_manual_attendance_log (staff_id, attendance_date, status, check_in, break_minutes, reason, actor)
         VALUES (?, ?, ?, ?, 0, 'Teacher app check-in', ?)`,
        [staff.id, date, status, now, user.name],
      );
    } else {
      const [latestRows] = await connection.query("SELECT break_minutes FROM staff_manual_attendance_log WHERE id=?",[existing.id]);
      const breakMinutes = num((latestRows as Row[])[0]?.break_minutes);
      const worked = Math.max(0, Math.floor((toSeconds(now) - toSeconds(text(existing.check_in) || now)) / 60) - breakMinutes);
      await connection.query(
        "UPDATE staff_manual_attendance_log SET check_out = ?, status = ? WHERE id = ?",
        [now, status, num(existing?.id)],
      );
      // The day unit first, so the record below always has somewhere to land.
      await connection.query(
        `INSERT IGNORE INTO attendance_units
          (person_type,person_id,person_name,person_code,campus,department_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
         VALUES ('Staff',?,?,?,?,?,?,1,'Daily','08:00:00','16:00:00',480)`,
        [staff.id, staff.name, staff.employeeId, staff.campus, staff.department, date],
      );
      await connection.query(
        `INSERT INTO attendance_records
          (unit_id, person_type, person_id, person_name, person_code, campus, department_name,
           unit_date, unit_no, unit_label, status, source, source_detail, late_minutes, worked_minutes, remark, is_finalized, finalized_at, finalized_by, marked_by)
         SELECT au.id, 'Staff', ?, ?, ?, ?, ?, ?, 1, 'Daily', ?, 'Manual', 'Teacher app check-out', ?, ?, ?, 1, NOW(), ?, ? FROM attendance_units au WHERE au.person_type='Staff' AND au.person_id=? AND au.unit_date=? AND au.unit_no=1
         ON DUPLICATE KEY UPDATE status=VALUES(status), worked_minutes=VALUES(worked_minutes), marked_by=VALUES(marked_by)`,
        [staff.id, staff.name, staff.employeeId, staff.campus, staff.department, date, status, 0, worked, "Checked out from the teacher app", user.name, user.name, staff.id, date],
      );
    }
    if (kind === "check-in") {
      await connection.query(
        `INSERT IGNORE INTO attendance_units
          (person_type,person_id,person_name,person_code,campus,department_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
         VALUES ('Staff',?,?,?,?,?,?,1,'Daily','08:00:00','16:00:00',480)`,
        [staff.id, staff.name, staff.employeeId, staff.campus, staff.department, date],
      );
      await connection.query(
        `INSERT INTO attendance_records
          (unit_id, person_type, person_id, person_name, person_code, campus, department_name,
           unit_date, unit_no, unit_label, status, source, source_detail, late_minutes, worked_minutes, remark, is_finalized, finalized_at, finalized_by, marked_by)
         SELECT au.id, 'Staff', ?, ?, ?, ?, ?, ?, 1, 'Daily', ?, 'Manual', 'Teacher app check-in', ?, 0, ?, 1, NOW(), ?, ? FROM attendance_units au WHERE au.person_type='Staff' AND au.person_id=? AND au.unit_date=? AND au.unit_no=1
         ON DUPLICATE KEY UPDATE status=VALUES(status), late_minutes=VALUES(late_minutes), marked_by=VALUES(marked_by)`,
        [staff.id, staff.name, staff.employeeId, staff.campus, staff.department, date, status, lateMinutes, "Checked in from the teacher app", user.name, user.name, staff.id, date],
      );
    }
    await connection.commit();
    return json({ ok: true, checkIn: await checkInToday(staff) });
  } catch (error) {
    await connection.rollback();
    if (error instanceof BreakConflict) return json({ error: error.message }, 409);
    console.error("Teacher check stamp failed:", error);
    return json({ error: "The stamp could not be saved." }, 500);
  } finally {
    connection.release();
  }
}

async function stampBreak(user: SessionUser, staff: StaffRow | null, action: "break-start" | "break-end") {
  if (!staff) return json({ error:"No staff record is linked to this account." },404);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM staff WHERE id=? FOR UPDATE",[staff.id]);
    await changeBreak(connection,staff.id,todayKey(),action,user.name);
    await connection.commit();
    return json({ ok:true,checkIn:await checkInToday(staff) });
  } catch (error) {
    await connection.rollback();
    if (error instanceof BreakConflict) return json({ error:error.message },409);
    console.error("Teacher break failed:",error);
    return json({ error:"The break could not be saved. Please refresh and try again." },500);
  } finally { connection.release(); }
}

/* -------------------------------------------------------------------- routes */

export async function GET(request: Request) {
  return corsResponse(request, await readTeacher(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await actOnTeacher(request));
}

async function gate(): Promise<{ error: Response } | { user: SessionUser; staff: StaffRow | null }> {
  const user = await getSessionUser();
  if (!user) return { error: json({ error: "Your session has expired. Please sign in again." }, 401) };
  if (user.role !== "staff" && user.role !== "admin") return { error: json({ error: "Teacher access required." }, 403) };
  const staff = await staffFor(user);
  return { user, staff };
}

async function readTeacher(request: Request) {
  const params = new URL(request.url).searchParams;
  const gated = await gate();
  if ("error" in gated) return gated.error;
  const { user, staff } = gated;
  try {
    switch (clean(params.get("view")) || "home") {
      case "home": return json(await homeView(staff, user, params));
      case "attendance": return json(await attendanceView(staff, user, params));
      case "students": return json(await studentsView(staff, user, params));
      case "diary": return json(await diaryView(staff, user));
      case "marks": return json(await marksView(staff, user, params));
      case "remarks": return json(await remarksView(staff, user));
      case "remark-detail": return await remarkDetailView(staff, user, params);
      case "plan": return json(await planView(staff, user));
      case "salary": return json(await salaryView(staff, user));
      case "self-attendance": return await selfAttendanceView(staff, params);
      default: return json({ error: "Choose a valid teacher view." }, 400);
    }
  } catch (error) {
    console.error("Teacher portal read failed:", error);
    return json({ error: "The teacher portal could not be opened." }, 500);
  }
}

async function actOnTeacher(request: Request) {
  const gated = await gate();
  if ("error" in gated) return gated.error;
  const { user, staff } = gated;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Choose a valid action." }, 400);
  try {
    switch (clean(body.action)) {
      case "save-attendance": return await saveAttendance(user, body);
      case "publish-diary": return await publishDiary(user, body);
      case "send-diary-whatsapp": return await sendDiaryWhatsApp(staff, user, body);
      case "save-marks": return await saveMarks(user, body);
      case "save-remark": return await saveRemark(user, staff, body);
      case "break-start": return await stampBreak(user, staff, "break-start");
      case "break-end": return await stampBreak(user, staff, "break-end");
      case "check-in": return await stampCheck(user, staff, "check-in");
      case "check-out": return await stampCheck(user, staff, "check-out");
      default: return json({ error: "Choose a valid teacher action." }, 400);
    }
  } catch (error) {
    console.error("Teacher portal action failed:", error);
    return json({ error: "The action could not be completed." }, 500);
  }
}
