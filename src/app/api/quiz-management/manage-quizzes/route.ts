import { randomBytes } from "node:crypto";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import type { SessionUser } from "@/lib/session";
import { draftProblem, totalPoints, type QuizOverview } from "@/lib/school-quizzes";
import {
  goodId, QuizError, quizFailure, quizQuery, quizResponse, quizRoster, quizTransaction,
  readAttempt, readDraft, readQuiz, submitAttempt, tokenHash, type QuizQuery,
} from "@/lib/school-quizzes-server";

function scope(user: SessionUser, campus: string) {
  return {
    sql: (campus ? " AND q.campus = ?" : "") + (user.role !== "admin" ? " AND q.created_by_id = ?" : ""),
    params: [...(campus ? [campus] : []), ...(user.role !== "admin" ? [user.id] : [])],
  };
}

async function scopedQuiz(q: QuizQuery, id: number, user: SessionUser, campus: string, lock = false) {
  const boundary = scope(user, campus);
  const [row] = await q("SELECT q.* FROM school_quizzes q WHERE q.id = ?" + boundary.sql + (lock ? " FOR UPDATE" : ""), [id, ...boundary.params]);
  if (!row) throw new QuizError("The quiz is unavailable in this scope.", 404);
  return readQuiz(row);
}

const staff = (user: SessionUser) => user.role === "admin" || user.role === "staff";

export async function GET(request: Request) {
  return corsResponse(request, await readManagement(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function readManagement(request: Request) {
  const user = await getSessionUser();
  if (!user) return quizResponse({ error: "Unauthorized" }, 401);
  if (!staff(user)) return quizResponse({ error: "Staff access is required." }, 403);
  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const id = Number(searchParams.get("quizId"));
  if (searchParams.has("quizId") && !goodId(id)) return quizResponse({ error: "Choose a valid quiz." }, 400);

  try {
    if (id) {
      const quiz = await scopedQuiz(quizQuery, id, user, campus);
      const [students, rows] = quiz.publishedAt ? await Promise.all([
        quizRoster(quizQuery, quiz),
        quizQuery(`SELECT a.*, s.full_name AS student_name FROM school_quiz_attempts a LEFT JOIN students s ON s.id = a.student_id
          WHERE a.quiz_id = ? ORDER BY a.id DESC`, [id]),
      ]) : [[], []];
      return quizResponse({ quiz, students, attempts: rows.map(readAttempt), serverTime: Date.now() });
    }

    const boundary = scope(user, campus);
    const [quizzes, campuses, sessions, classes, subjects] = await Promise.all([
      quizQuery("SELECT q.* FROM school_quizzes q WHERE 1=1" + boundary.sql + " ORDER BY q.id DESC", boundary.params),
      quizQuery("SELECT name FROM campuses WHERE status = 'Active'" + (campus ? " AND name = ?" : "") + " ORDER BY sort_order, name", campus ? [campus] : []),
      quizQuery("SELECT id, name, status FROM academic_years ORDER BY (status = 'Active') DESC, id DESC"),
      quizQuery("SELECT id, name FROM classes WHERE status = 'Active' ORDER BY name"),
      quizQuery("SELECT id, name FROM subjects WHERE status = 'Active' ORDER BY name"),
    ]);
    const counts = quizzes.length ? await quizQuery(`SELECT quiz_id, COUNT(*) AS attempts,
      SUM(submitted_at IS NOT NULL AND JSON_CONTAINS(scores, 'null')) AS pending,
      SUM(released_at IS NOT NULL) AS released FROM school_quiz_attempts WHERE quiz_id IN (?) GROUP BY quiz_id`,
    [quizzes.map((quiz) => quiz.id)]) : [];
    const totals = new Map(counts.map((row) => [Number(row.quiz_id), row]));
    const named = (rows: typeof classes) => rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
    return quizResponse({
      quizzes: quizzes.map((row) => {
        const quiz = readQuiz(row), metrics = totals.get(quiz.id);
        return {
          id: quiz.id, title: quiz.title, campus: quiz.campus, className: quiz.className, subjectName: quiz.subjectName,
          opens: quiz.opens, closes: quiz.closes, publishedAt: quiz.publishedAt, questionCount: quiz.questions.length,
          total: totalPoints(quiz.questions), attempts: Number(metrics?.attempts) || 0,
          pending: Number(metrics?.pending) || 0, released: Number(metrics?.released) || 0,
        };
      }),
      catalog: {
        campuses: campuses.map((row) => String(row.name)),
        sessions: sessions.map((row) => ({ id: Number(row.id), name: String(row.name), active: row.status === "Active" })),
        classes: named(classes), subjects: named(subjects),
      },
      serverTime: Date.now(),
    } satisfies QuizOverview);
  } catch (error) {
    return quizFailure(error);
  }
}

export async function POST(request: Request) {
  return corsResponse(request, await writeManagement(request));
}

async function writeManagement(request: Request) {
  const user = await getSessionUser();
  if (!user) return quizResponse({ error: "Unauthorized" }, 401);
  if (!staff(user)) return quizResponse({ error: "Staff access is required." }, 403);
  const campus = campusFromCookie(request);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return quizResponse({ error: "Enter a valid quiz action." }, 400);
  const id = Number(body.quizId || 0);

  try {
    if (body.kind === "save" || body.kind === "publish") {
      if (!Number.isSafeInteger(id) || id < 0 || (!id && body.kind === "publish")) throw new QuizError("Save the draft before publishing.");
      const draft = readDraft(body);
      const problem = draftProblem(draft, body.kind === "publish");
      if (problem) throw new QuizError(problem);
      if (campus && campus !== draft.campus) throw new QuizError("Choose a campus within the current campus selection.");
      const result = await quizTransaction(async (q) => {
        if (id) {
          const existing = await scopedQuiz(q, id, user, campus, true);
          if (existing.publishedAt || existing.revision !== Number(body.revision)) throw new QuizError("The quiz changed. Refresh its draft before continuing.", 409);
        }
        const [selectedCampus] = await q("SELECT name FROM campuses WHERE name = ? AND status = 'Active'", [draft.campus]);
        const [session] = await q("SELECT name FROM academic_years WHERE id = ?", [draft.sessionId]);
        const [selectedClass] = await q("SELECT name FROM classes WHERE id = ? AND status = 'Active'", [draft.classId]);
        const [subject] = await q("SELECT name FROM subjects WHERE id = ? AND status = 'Active'", [draft.subjectId]);
        if (!selectedCampus || !session || !selectedClass || !subject) throw new QuizError("Refresh and choose an available campus, session, class and subject.", 409);
        const publication = body.kind === "publish" ? Date.now() : null;
        if (publication && draft.closes <= publication) throw new QuizError("Set a closing time in the future before publishing.");
        const fields = [draft.title, selectedCampus.name, draft.sessionId, session.name, draft.classId, selectedClass.name, draft.subjectId,
          subject.name, draft.passPercent, draft.duration, draft.attemptLimit, draft.opens, draft.closes, draft.release, JSON.stringify(draft.questions), publication];
        const assignments = `title = ?, campus = ?, session_id = ?, session_name = ?, class_id = ?, class_name = ?, subject_id = ?,
          subject_name = ?, pass_percent = ?, duration_minutes = ?, attempt_limit = ?, opens_at = ?, closes_at = ?, release_policy = ?, questions = ?, published_at = ?`;
        if (id) {
          await q("UPDATE school_quizzes SET " + assignments + ", revision = revision + 1 WHERE id = ?", [...fields, id]);
          return scopedQuiz(q, id, user, campus);
        }
        const insert = await q("INSERT INTO school_quizzes SET " + assignments + ", created_by_id = ?", [...fields, user.id]) as unknown as { insertId: number };
        return scopedQuiz(q, insert.insertId, user, campus);
      });
      return quizResponse({ quiz: result });
    }

    if (!goodId(id)) throw new QuizError("Choose a published quiz.");
    return await quizTransaction(async (q) => {
      const quiz = await scopedQuiz(q, id, user, campus, true);
      if (!quiz.publishedAt) throw new QuizError("Publish the quiz first.", 409);
      const now = Date.now();
      if (body.kind === "access") {
        const student = Number(body.studentId);
        if (!goodId(student) || !(await quizRoster(q, quiz, student)).length) throw new QuizError("Choose an eligible student from the quiz roster.", 404);
        const expires = quiz.closes + 30 * 86400000;
        if (expires <= now) throw new QuizError("The quiz access period has ended.", 409);
        const token = randomBytes(32).toString("hex");
        await q(`INSERT INTO school_quiz_access (quiz_id, student_id, token_hash, expires_at) VALUES (?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), expires_at = VALUES(expires_at)`, [id, student, tokenHash(token), expires]);
        return quizResponse({ token, expires });
      }

      if (!["review", "release", "finalize"].includes(String(body.kind))) throw new QuizError("Choose a valid quiz action.");
      const attemptId = Number(body.attemptId);
      if (!goodId(attemptId)) throw new QuizError("Choose an attempt.");
      const [row] = await q("SELECT * FROM school_quiz_attempts WHERE id = ? AND quiz_id = ? FOR UPDATE", [attemptId, id]);
      if (!row) throw new QuizError("The attempt is unavailable.", 404);
      const attempt = readAttempt(row);
      if (body.kind === "finalize") {
        if (attempt.submitted === null && attempt.due > now) throw new QuizError("The student still has time to submit.", 409);
        if (attempt.submitted === null) await submitAttempt(q, quiz, attempt, now);
        return quizResponse({ message: "Expired attempt submitted from its saved answers." });
      }
      if (attempt.submitted === null || attempt.released || attempt.revision !== Number(body.revision)) {
        throw new QuizError("Refresh the attempt before reviewing or releasing it.", 409);
      }
      if (body.kind === "release") {
        if (attempt.scores.some((score) => score === null)) throw new QuizError("Finish scoring written answers before releasing.", 409);
        await q("UPDATE school_quiz_attempts SET released_at = ?, revision = revision + 1 WHERE id = ?", [now, attemptId]);
        return quizResponse({ message: "Result released." });
      }

      const submittedScores: unknown[] = Array.isArray(body.scores) ? body.scores : [];
      if (submittedScores.length !== quiz.questions.length) throw new QuizError("Enter the written scores before saving.");
      const scores = quiz.questions.map((question, index) => {
        if (question.type !== "written" || attempt.answers[index] === null) return attempt.scores[index];
        const value = submittedScores[index];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > question.points) {
          throw new QuizError("A written score must be a whole number within the question maximum.");
        }
        return value;
      });
      const release = quiz.release === "after-review" ? now : null;
      await q("UPDATE school_quiz_attempts SET scores = ?, reviewed_by_id = ?, released_at = ?, revision = revision + 1 WHERE id = ?",
        [JSON.stringify(scores), user.id, release, attemptId]);
      return quizResponse({ message: release ? "Review complete and result released." : "Written scores saved." });
    });
  } catch (error) {
    return quizFailure(error);
  }
}

