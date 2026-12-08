import { compareSync, hashSync } from "bcryptjs";
import { db, query } from "@/lib/db";
import { createPortalPass, verifyPortalPass } from "@/lib/lms-portal-pass";
import { portalContinue } from "@/lib/lms-portal-learn";

/**
 * The student portal — the separate door into the school for students.
 *
 * A student signs in with their admission number and the PIN the school set
 * for them. The check runs against the register and the portal account, and
 * it hands back one pass that names the student. Everything after that — the
 * course list, a lesson, an asset, a live session — is answered against
 * that pass, so a student only ever sees their own work.
 */

export type PortalStudent = {
  id: number;
  name: string;
  admissionNo: string;
  grade: string;
  section: string;
  campus: string;
};

export type PortalCourse = {
  id: number;
  courseCode: string;
  title: string;
  summary: string;
  className: string;
  teacherName: string;
  lessonCount: number;
  completedLessons: number;
  progressPct: number;
  enrollmentStatus: string;
  enrolledAt: string;
};

export type PortalLesson = {
  id: number;
  courseId: number;
  sequenceNo: number;
  title: string;
  lessonType: string;
  content: string;
  durationMinutes: number;
  releaseDate: string;
  learnerState: string;
};

export type PortalLive = {
  id: number;
  kind: string;
  title: string;
  subject: string;
  teacherName: string;
  status: string;
  roomCode: string;
  startsAt: string;
  durationMinutes: number;
  courseId: number;
};

const stamp = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Karachi",
});
const moment = (value: unknown) => {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? "" : stamp.format(parsed).replace(",", "");
};

const day = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Karachi",
});
const dayOf = (value: unknown) => {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? "" : day.format(parsed);
};

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The student behind a pass, with the school details they see. */
export async function portalStudent(studentId: number): Promise<PortalStudent | null> {
  const rows = await query<Record<string, unknown>>(
    `SELECT id, full_name, admission_no, grade, section, campus FROM students WHERE id = ? LIMIT 1`,
    [studentId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.full_name || ""),
    admissionNo: String(row.admission_no || ""),
    grade: String(row.grade || ""),
    section: String(row.section || ""),
    campus: String(row.campus || ""),
  };
}

/** Every course the student is enrolled in, with the progress they made. */
export async function portalCourses(studentId: number): Promise<PortalCourse[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT c.id, c.course_code, c.title, c.summary, c.class_name, c.teacher_name,
            e.status AS enrollment_status, e.progress_pct, e.enrolled_at,
            (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = c.id AND l.status = 'Published') AS lesson_count,
            (SELECT COUNT(*) FROM lms_lesson_progress p
               JOIN lms_lessons l ON l.id = p.lesson_id
              WHERE p.enrollment_id = e.id AND p.status = 'Completed' AND l.status = 'Published') AS completed_lessons
       FROM lms_enrollments e
       JOIN lms_courses c ON c.id = e.course_id
      WHERE e.student_id = ? AND e.status <> 'Withdrawn' AND c.status = 'Published'
      ORDER BY c.class_name ASC, c.title ASC`,
    [studentId],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    courseCode: String(row.course_code || ""),
    title: String(row.title || ""),
    summary: String(row.summary || ""),
    className: String(row.class_name || ""),
    teacherName: String(row.teacher_name || ""),
    lessonCount: Number(row.lesson_count || 0),
    completedLessons: Number(row.completed_lessons || 0),
    progressPct: Number(row.progress_pct || 0),
    enrollmentStatus: String(row.enrollment_status || "Active"),
    enrolledAt: dayOf(row.enrolled_at),
  }));
}

/** The published lessons of one course, with the state of this learner. */
export async function portalLessons(courseId: number, enrollmentId: number): Promise<PortalLesson[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT l.id, l.course_id, l.sequence_no, l.title, l.lesson_type, l.content,
            l.duration_minutes, l.release_date,
            (SELECT p.status FROM lms_lesson_progress p
              WHERE p.enrollment_id = ? AND p.lesson_id = l.id) AS learner_state
       FROM lms_lessons l
      WHERE l.course_id = ? AND l.status = 'Published'
      ORDER BY l.sequence_no, l.id`,
    [enrollmentId, courseId],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    courseId: Number(row.course_id),
    sequenceNo: Number(row.sequence_no),
    title: String(row.title || ""),
    lessonType: String(row.lesson_type || ""),
    content: String(row.content || ""),
    durationMinutes: Number(row.duration_minutes || 0),
    releaseDate: dayOf(row.release_date),
    learnerState: String(row.learner_state || ""),
  }));
}

/** The live sessions and video calls this student may join. */
export async function portalLive(student: PortalStudent, courseIds: number[]): Promise<PortalLive[]> {
  // The course list is expanded into plain values: the driver does not take
  // an array inside an array.
  const courseList = courseIds.length ? courseIds.map((id) => Number(id)) : [0];
  const placeholders = courseList.map(() => "?").join(", ");
  const rows = await query<Record<string, unknown>>(
    `SELECT id, kind, title, subject, teacher_name, status, room_code, starts_at, duration_minutes, course_id
       FROM live_classes
      WHERE status IN ('Scheduled', 'Live')
        AND (course_id IN (${placeholders})
             OR (course_id IS NULL
                 AND (class_name IS NULL OR class_name = '' OR class_name = 'All Classes' OR class_name = ?)
                 AND (campus IS NULL OR campus = '' OR campus = ?)))
      ORDER BY (course_id IS NOT NULL) DESC, (status = 'Live') DESC, starts_at
      LIMIT 50`,
    [...courseList, student.grade, student.campus],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    kind: String(row.kind || "class"),
    title: String(row.title || ""),
    subject: String(row.subject || ""),
    teacherName: String(row.teacher_name || ""),
    status: String(row.status || "Scheduled"),
    roomCode: String(row.room_code || ""),
    startsAt: moment(row.starts_at),
    durationMinutes: Number(row.duration_minutes || 0),
    courseId: row.course_id === null || row.course_id === undefined ? 0 : Number(row.course_id),
  }));
}

/** Everything the portal shows after a successful sign-in. */
export async function portalPayload(pass: { studentId: number; name: string; admissionNo: string }) {
  const student = await portalStudent(pass.studentId);
  if (!student) return null;
  const courses = await portalCourses(pass.studentId);
  const live = await portalLive(student, courses.map((course) => course.id));
  const carryOn = await portalContinue(student);
  return {
    pass: createPortalPass(student.id, student.name, student.admissionNo),
    student,
    courses,
    liveClasses: live,
    // The lesson to carry on with — the server decides which one it is.
    continueWith: carryOn,
    summary: {
      courses: courses.length,
      lessons: courses.reduce((total, course) => total + course.lessonCount, 0),
      completed: courses.reduce((total, course) => total + course.completedLessons, 0),
      averageProgress: courses.length
        ? Math.round(courses.reduce((total, course) => total + course.progressPct, 0) / courses.length)
        : 0,
      liveNow: live.filter((item) => item.status === "Live").length,
    },
  };
}

/* --------------------------------------------------------------- sign-in */

export type PortalSignInResult =
  | { ok: true; payload: Awaited<ReturnType<typeof portalPayload>> }
  | { ok: false; error: string; status: number };

const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;

/**
 * Check an admission number and a PIN.
 *
 * Every attempt is written to the portal log, and the account locks for a
 * while after too many wrong PINs. The message never says whether the
 * admission number exists.
 */
export async function signInToPortal(
  admissionNo: string,
  pin: string,
  ipAddress: string,
): Promise<PortalSignInResult> {
  const admission = clean(admissionNo).toUpperCase();
  const code = clean(pin);

  const writeLog = (studentId: number | null, outcome: string) =>
    db.query(
      "INSERT INTO student_portal_logins (student_id, admission_no, outcome, ip_address) VALUES (?, ?, ?, ?)",
      [studentId, admission.slice(0, 32), outcome, ipAddress.slice(0, 64)],
    ).catch(() => undefined);

  if (!admission || !code) return { ok: false, error: "Enter your admission number and PIN.", status: 400 };

  const [accounts] = await db.query(
    `SELECT a.id, a.student_id, a.pin_hash, a.status, a.failed_login_attempts, a.locked_until,
            s.full_name, s.status AS student_status
       FROM student_portal_accounts a
       JOIN students s ON s.id = a.student_id
      WHERE a.admission_no = ? LIMIT 1`,
    [admission],
  );
  const account = (accounts as Record<string, unknown>[])[0];

  if (!account) {
    await writeLog(null, "No Account");
    return { ok: false, error: "That admission number and PIN do not match.", status: 401 };
  }

  const studentId = Number(account.student_id);

  if (String(account.status) === "Disabled") {
    await writeLog(studentId, "Locked");
    return { ok: false, error: "Your portal access is turned off. Please ask the school office.", status: 403 };
  }

  if (account.locked_until && new Date(String(account.locked_until)).getTime() > Date.now()) {
    await writeLog(studentId, "Locked");
    return { ok: false, error: "Too many wrong PINs. Please try again in a few minutes.", status: 429 };
  }

  if (String(account.student_status) !== "Active") {
    await writeLog(studentId, "Inactive Student");
    return { ok: false, error: "Your student record is not active. Please ask the school office.", status: 403 };
  }

  if (!String(account.pin_hash || "") || !compareSync(code, String(account.pin_hash))) {
    const attempts = Number(account.failed_login_attempts || 0) + 1;
    const lock = attempts >= LOCK_AFTER;
    await db.query(
      `UPDATE student_portal_accounts
          SET failed_login_attempts = ?, locked_until = ?
        WHERE id = ?`,
      [lock ? 0 : attempts, lock ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000) : null, Number(account.id)],
    ).catch(() => undefined);
    await writeLog(studentId, "Wrong PIN");
    return { ok: false, error: "That admission number and PIN do not match.", status: 401 };
  }

  await db.query(
    "UPDATE student_portal_accounts SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE id = ?",
    [Number(account.id)],
  ).catch(() => undefined);
  await writeLog(studentId, "Success");

  const payload = await portalPayload({ studentId, name: String(account.full_name || ""), admissionNo: admission });
  if (!payload) return { ok: false, error: "Your student record could not be opened.", status: 404 };
  return { ok: true, payload };
}

/* ---------------------------------------------------------- staff helpers */

/**
 * A student sets their own PIN, once.
 *
 * The school office is the usual source of a PIN, but a student who has never
 * used the portal should not be stuck without one. The register already holds
 * the date of birth, so the admission number plus the date of birth is
 * enough to open the door the first time — and only the first time. After
 * that a PIN is reset by the school, never by the student.
 */
export async function setOwnPin(
  admissionNo: string,
  dateOfBirth: string,
  pin: string,
  ipAddress: string,
): Promise<PortalSignInResult> {
  const admission = clean(admissionNo).toUpperCase();
  const birth = clean(dateOfBirth);
  const code = clean(pin);

  const writeLog = (studentId: number | null, outcome: string) =>
    db.query(
      "INSERT INTO student_portal_logins (student_id, admission_no, outcome, ip_address) VALUES (?, ?, ?, ?)",
      [studentId, admission.slice(0, 32), outcome, ipAddress.slice(0, 64)],
    ).catch(() => undefined);

  if (!admission || !birth || !code) {
    return { ok: false, error: "Fill in your admission number, date of birth and a PIN.", status: 400 };
  }
  if (!/^\d{4,12}$/.test(code)) {
    return { ok: false, error: "A PIN is 4 to 12 digits — numbers only.", status: 400 };
  }

  // Too many failed attempts for this admission number in the last hour:
  // the door stays shut for a while.
  const [attempts] = await db.query(
    `SELECT COUNT(*) AS total FROM student_portal_logins
      WHERE admission_no = ? AND outcome = 'Setup Failed' AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
    [admission],
  );
  if (Number((attempts as { total?: number }[])[0]?.total || 0) >= 5) {
    await writeLog(null, "Setup Failed");
    return { ok: false, error: "Too many tries. Please ask the school office for your PIN.", status: 429 };
  }

  // The date of birth is compared inside the database, so a timezone never
  // shifts a birthday by a day.
  const [rows] = await db.query(
    `SELECT id, full_name, status FROM students
      WHERE admission_no = ? AND date_of_birth = ? LIMIT 1`,
    [admission, birth],
  );
  const student = (rows as Record<string, unknown>[])[0];
  if (!student) {
    await writeLog(null, "Setup Failed");
    return { ok: false, error: "That admission number and date of birth do not match.", status: 401 };
  }

  const studentId = Number(student.id);
  if (String(student.status) !== "Active") {
    await writeLog(studentId, "Setup Failed");
    return { ok: false, error: "Your student record is not active. Please ask the school office.", status: 403 };
  }

  const [existing] = await db.query(
    "SELECT id FROM student_portal_accounts WHERE student_id = ? LIMIT 1",
    [studentId],
  );
  if ((existing as unknown[]).length) {
    await writeLog(studentId, "Setup Failed");
    return {
      ok: false,
      error: "Your portal PIN is already set. Ask the school office to reset it.",
      status: 409,
    };
  }

  await setPortalPin(studentId, code, "Student (self service)");
  await writeLog(studentId, "Setup");

  const payload = await portalPayload({
    studentId,
    name: String(student.full_name || ""),
    admissionNo: admission,
  });
  if (!payload) return { ok: false, error: "Your student record could not be opened.", status: 404 };
  return { ok: true, payload };
}

/** Set (or reset) the portal PIN of a student. */
export async function setPortalPin(studentId: number, pin: string, createdBy: string) {
  const pinHash = hashSync(pin, 10);
  await db.query(
    `INSERT INTO student_portal_accounts (student_id, admission_no, pin_hash, pin_hint, status, created_by)
     SELECT s.id, s.admission_no, ?, ?, 'Active', ? FROM students s WHERE s.id = ?
     ON DUPLICATE KEY UPDATE pin_hash = VALUES(pin_hash), pin_hint = VALUES(pin_hint), status = 'Active', created_by = VALUES(created_by)`,
    [pinHash, pin.slice(-2), createdBy, studentId],
  );
}

export { verifyPortalPass };
