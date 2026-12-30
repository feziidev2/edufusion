import { randomBytes } from "node:crypto";
import { db, query } from "@/lib/db";
import { quizQuery, quizRoster, readAttempt, readQuiz, tokenHash } from "@/lib/school-quizzes-server";
import { quizStatus, scorePoints, totalPoints } from "@/lib/school-quizzes";
import { verifyPortalPass } from "@/lib/lms-portal-pass";
import type { PortalStudent } from "@/lib/lms-portal";

/**
 * The rest of the student's school, on the phone.
 *
 * The quiz list, the quiz access token, the recordings of the classes the
 * student is in and the certificates that were issued to the student — all
 * of it read through the pass, and all of it through the helpers the web
 * console already uses, so the phone and the desk always answer the same.
 */

type Row = Record<string, unknown>;

const number = (value: unknown) => Number(value || 0);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The pass of a request: the header first, the old query parameter second. */
export function passOf(request: Request): { studentId: number; name: string; admissionNo: string } | null {
  const header = request.headers.get("x-portal-pass");
  const queryToken = new URL(request.url).searchParams.get("t");
  return verifyPortalPass(header || queryToken);
}

/* --------------------------------------------------------------- quizzes */

export type PortalQuiz = {
  id: number;
  title: string;
  subjectName: string;
  className: string;
  campus: string;
  opens: number;
  closes: number;
  duration: number;
  attemptLimit: number;
  attemptsUsed: number;
  passPercent: number;
  status: string;
  questionCount: number;
  totalPoints: number;
  scorePublished: boolean;
  score: number | null;
  passed: boolean | null;
  attemptState: "not-started" | "in-progress" | "submitted" | "released";
  canResume: boolean;
  canStart: boolean;
};

/**
 * The quizzes this student may sit.
 *
 * A quiz is only listed when it is published and the student is on its
 * roster — the same roster the staff screen shows. A quiz that has not been
 * marked yet is not a zero: it carries no score at all.
 */
export async function portalQuizzes(student: PortalStudent): Promise<PortalQuiz[]> {
  const q = quizQuery;
  const published = await q(
    "SELECT * FROM school_quizzes WHERE published_at IS NOT NULL ORDER BY opens_at DESC LIMIT 200",
  );

  const mine: PortalQuiz[] = [];
  for (const row of published) {
    const quiz = readQuiz(row);
    const [onRoster] = await quizRoster(q, quiz, student.id);
    if (!onRoster) continue;

    const attempts = await q(
      "SELECT * FROM school_quiz_attempts WHERE quiz_id = ? AND student_id = ? ORDER BY attempt_no DESC",
      [quiz.id, student.id],
    );
    const list = attempts.map(readAttempt);
    const used = list.length;
    const latest = list[0] ?? null;
    const released = Boolean(latest?.released);
    const maximum = totalPoints(quiz.questions);
    const points = released ? scorePoints(latest!.scores ?? []) : null;

    mine.push({
      id: quiz.id,
      title: quiz.title,
      subjectName: quiz.subjectName,
      className: quiz.className,
      campus: quiz.campus,
      opens: quiz.opens,
      closes: quiz.closes,
      duration: quiz.duration,
      attemptLimit: quiz.attemptLimit,
      attemptsUsed: used,
      passPercent: quiz.passPercent,
      status: quizStatus(quiz, Date.now()),
      questionCount: quiz.questions.length,
      totalPoints: maximum,
      scorePublished: released,
      score: points,
      passed: points === null ? null : maximum ? points * 100 >= quiz.passPercent * maximum : null,
      attemptState: !latest ? "not-started" : released ? "released" : latest.submitted !== null || latest.due <= Date.now() ? "submitted" : "in-progress",
      canResume: !!latest && latest.submitted === null && latest.due > Date.now(),
      canStart: Date.now() >= quiz.opens && Date.now() < quiz.closes && used < quiz.attemptLimit && (!latest || latest.submitted !== null),
    });
  }
  return mine;
}

/**
 * An attempt token for one quiz.
 *
 * The staff screen hands a student a link with a token in it. The phone
 * asks for its own: the server checks the pass, the roster and the
 * publication, and writes the token into the access row of this student and
 * this quiz. Only the hash of the token is stored.
 */
export async function portalQuizToken(
  student: PortalStudent,
  quizId: number,
): Promise<{ token: string; expiresAt: number }> {
  const q = quizQuery;
  const [row] = await q("SELECT * FROM school_quizzes WHERE id = ? AND published_at IS NOT NULL LIMIT 1", [quizId]);
  if (!row) throw new Error("That quiz is not available.");
  const quiz = readQuiz(row);

  const [onRoster] = await quizRoster(q, quiz, student.id);
  if (!onRoster) throw new Error("You are not on the list for this quiz.");

  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  // An authenticated student may reopen their own submitted result after the
  // quiz closes. Starting/submitting still follows the quiz window in the
  // attempt handler; this ticket only lasts for one portal session.
  const expiresAt = now + 12 * 60 * 60 * 1000;

  await db.query(
    `INSERT INTO school_quiz_access (quiz_id, student_id, token_hash, expires_at)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), expires_at = VALUES(expires_at)`,
    [quiz.id, student.id, tokenHash(token), expiresAt],
  );

  return { token, expiresAt };
}

/* ------------------------------------------------------------ recordings */

export type PortalRecording = {
  id: number;
  classId: number;
  classTitle: string;
  courseId: number;
  courseTitle: string;
  name: string;
  mime: string;
  sizeBytes: number;
  durationSeconds: number | null;
  createdAt: string;
  url: string;
};

/**
 * The recordings of the live classes the student is enrolled in.
 *
 * The staff route stays staff only; this one is the same answer for the
 * student, and only for the courses the student is actually in.
 */
export async function portalRecordings(student: PortalStudent, courseId?: number): Promise<PortalRecording[]> {
  const rows = await query<Row>(
    `SELECT r.id, r.class_id, r.file_name, r.mime, r.size_bytes, r.duration_seconds, r.created_at,
            c.title AS class_title, c.course_id, k.title AS course_title
       FROM live_class_recordings r
       JOIN live_classes c ON c.id = r.class_id
       LEFT JOIN lms_courses k ON k.id = c.course_id
      WHERE (c.course_id IS NULL OR c.course_id IN (
              SELECT course_id FROM lms_enrollments
               WHERE student_id = ? AND status <> 'Withdrawn'))
        ${courseId ? "AND c.course_id = ?" : ""}
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 60`,
    courseId ? [student.id, courseId] : [student.id],
  );

  return rows.map((row) => ({
    id: number(row.id),
    classId: number(row.class_id),
    classTitle: text(row.class_title),
    courseId: number(row.course_id || 0),
    courseTitle: text(row.course_title),
    name: text(row.file_name),
    mime: text(row.mime),
    sizeBytes: number(row.size_bytes),
    durationSeconds: row.duration_seconds === null ? null : number(row.duration_seconds),
    createdAt: text(row.created_at),
    url: `/api/lms/portal/recordings/${number(row.id)}`,
  }));
}

/** The recording file, for a student of the course the class belongs to. */
export async function studentMaySeeRecording(studentId: number, recordingId: number): Promise<Row | null> {
  const rows = await query<Row>(
    `SELECT r.id, r.file_name, r.stored_name, r.mime, r.size_bytes, c.campus AS campus
       FROM live_class_recordings r
       JOIN live_classes c ON c.id = r.class_id
      WHERE r.id = ?
        AND (c.course_id IS NULL OR c.course_id IN (
              SELECT course_id FROM lms_enrollments
               WHERE student_id = ? AND status <> 'Withdrawn'))
      LIMIT 1`,
    [recordingId, studentId],
  );
  return rows[0] ?? null;
}

/* ---------------------------------------------------------- certificates */

export type PortalCertificate = {
  id: number;
  type: string;
  title: string;
  number: string;
  issueDate: string;
  status: string;
  purpose: string;
  verifyCode: string;
  verifyUrl: string;
};

/**
 * The certificates that were issued to this student.
 *
 * Only the ones the school has finished with: a draft or a revoked
 * certificate is nobody else's business, and a student may not see a
 * certificate that belongs to another student.
 */
export async function portalCertificates(student: PortalStudent): Promise<PortalCertificate[]> {
  const rows = await query<Row>(
    `SELECT id, certificate_type, certificate_no, issue_date, status, purpose, verification_code
       FROM student_certificates
      WHERE student_id = ? AND status IN ('Verified', 'Approved', 'Issued')
      ORDER BY issue_date DESC, id DESC
      LIMIT 50`,
    [student.id],
  );

  return rows.map((row) => {
    const type = text(row.certificate_type);
    const code = text(row.verification_code);
    return {
      id: number(row.id),
      type,
      title: type,
      number: text(row.certificate_no),
      issueDate: text(row.issue_date).slice(0, 10),
      status: text(row.status),
      purpose: text(row.purpose),
      verifyCode: code,
      verifyUrl: `/api/certification/verify?code=${encodeURIComponent(code)}`,
    };
  });
}

/* ------------------------------------------------------- continue learning */

/**
 * The lesson to carry on with: the first unfinished published lesson of the
 * course the student touched last. The server decides — the phone only
 * draws the answer.
 */
export async function portalContinue(student: PortalStudent) {
  const rows = await query<Row>(
    `SELECT c.id AS course_id, c.title AS course_title, c.course_code,
            l.id AS lesson_id, l.title AS lesson_title, l.lesson_type, l.sequence_no,
            p.status AS learner_state, p.opened_at
       FROM lms_lesson_progress p
       JOIN lms_enrollments e ON e.id = p.enrollment_id AND e.student_id = ? AND e.status <> 'Withdrawn'
       JOIN lms_courses c ON c.id = e.course_id AND c.status = 'Published'
       JOIN lms_lessons l ON l.id = p.lesson_id AND l.status = 'Published'
      WHERE p.status <> 'Completed'
      ORDER BY p.opened_at DESC, e.id DESC
      LIMIT 1`,
    [student.id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    courseId: number(row.course_id),
    courseTitle: text(row.course_title),
    courseCode: text(row.course_code),
    lessonId: number(row.lesson_id),
    lessonTitle: text(row.lesson_title),
    lessonType: text(row.lesson_type),
    sequenceNo: number(row.sequence_no),
    learnerState: text(row.learner_state),
  };
}
