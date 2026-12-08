import {
  goodId, QuizError, quizFailure, quizResponse, quizRoster, quizTransaction,
  readAttempt, readQuiz, submitAttempt, tokenHash, validateAnswers,
} from "@/lib/school-quizzes-server";
import { scorePoints, totalPoints, type LearnerQuiz, type QuizAttempt } from "@/lib/school-quizzes";
import { corsPreflight, corsResponse } from "@/lib/cors";

export async function POST(request: Request) {
  return corsResponse(request, await attempt(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function attempt(request: Request) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const token = String(body?.token || "");
  const kind = String(body?.kind || "open");
  if (!/^[a-f0-9]{64}$/.test(token)) return quizResponse({ error: "The quiz access link is invalid." }, 404);
  if (!["open", "start", "save", "submit"].includes(kind)) return quizResponse({ error: "Choose a valid attempt action." }, 400);

  try {
    return await quizTransaction(async (q) => {
      const [grant] = await q("SELECT quiz_id, student_id, expires_at FROM school_quiz_access WHERE token_hash = ? FOR UPDATE", [tokenHash(token)]);
      const now = Date.now();
      if (!grant || Number(grant.expires_at) <= now) throw new QuizError("The quiz access link is unavailable or has expired.", 404);
      const [row] = await q("SELECT * FROM school_quizzes WHERE id = ? AND published_at IS NOT NULL", [grant.quiz_id]);
      if (!row) throw new QuizError("This quiz is unavailable.", 404);
      const quiz = readQuiz(row);
      const studentId = Number(grant.student_id);
      const [student] = await quizRoster(q, quiz, studentId);
      if (!student) throw new QuizError("This student is no longer eligible for the quiz.", 403);

      const [current] = await q("SELECT * FROM school_quiz_attempts WHERE quiz_id = ? AND student_id = ? ORDER BY attempt_no DESC LIMIT 1 FOR UPDATE", [quiz.id, studentId]);
      let attempt: QuizAttempt | null = current ? readAttempt(current) : null;
      if (attempt && attempt.submitted === null && now >= attempt.due) attempt = await submitAttempt(q, quiz, attempt, now);

      const canStart = () => now >= quiz.opens && now < quiz.closes &&
        (!attempt || (attempt.submitted !== null && attempt.attemptNo < quiz.attemptLimit));
      if (kind === "start" && (!attempt || attempt.submitted !== null)) {
        if (!canStart()) throw new QuizError("The quiz is closed or no attempts remain.", 409);
        const blanks = quiz.questions.map(() => null);
        const inserted = await q(
          "INSERT INTO school_quiz_attempts (quiz_id, student_id, attempt_no, started_at, due_at, answers, scores) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [quiz.id, studentId, (attempt?.attemptNo ?? 0) + 1, now, Math.min(quiz.closes, now + quiz.duration * 60000), JSON.stringify(blanks), JSON.stringify(blanks)],
        ) as unknown as { insertId: number };
        const [started] = await q("SELECT * FROM school_quiz_attempts WHERE id = ?", [inserted.insertId]);
        attempt = readAttempt(started);
      }

      if (kind === "save" || kind === "submit") {
        if (!attempt || !goodId(Number(body?.attemptId)) || Number(body?.attemptId) !== attempt.id) throw new QuizError("Open your current attempt first.", 409);
        if (attempt.submitted === null) {
          if (Number(body?.revision) !== attempt.revision) throw new QuizError("This attempt changed in another tab. Reload its saved answers.", 409);
          const answers = validateAnswers(quiz.questions, body?.answers);
          if (kind === "submit") attempt = await submitAttempt(q, quiz, attempt, now, answers);
          else {
            await q("UPDATE school_quiz_attempts SET answers = ?, revision = revision + 1 WHERE id = ?", [JSON.stringify(answers), attempt.id]);
            attempt = { ...attempt, answers, revision: attempt.revision + 1 };
          }
        }
      }

      const released = Boolean(attempt?.released);
      const previous = attempt && attempt.attemptNo > 1 ? await q(
        "SELECT attempt_no, scores FROM school_quiz_attempts WHERE quiz_id = ? AND student_id = ? AND attempt_no < ? AND released_at IS NOT NULL ORDER BY attempt_no DESC",
        [quiz.id, studentId, attempt.attemptNo],
      ) : [];
      const maximum = totalPoints(quiz.questions);
      const payload: LearnerQuiz = {
        quiz: { title: quiz.title, subjectName: quiz.subjectName, passPercent: quiz.passPercent, opens: quiz.opens, closes: quiz.closes,
          attemptLimit: quiz.attemptLimit, duration: quiz.duration },
        student: student.name,
        questions: attempt ? quiz.questions.map((question) => ({
          type: question.type, prompt: question.prompt, points: question.points, options: question.options,
          ...(released ? { answer: question.answer, rubric: question.rubric } : {}),
        })) : [],
        attempt: attempt ? {
          id: attempt.id, attemptNo: attempt.attemptNo, started: attempt.started, due: attempt.due,
          submitted: attempt.submitted, released: attempt.released, revision: attempt.revision, answers: attempt.answers,
          ...(released ? { scores: attempt.scores } : {}),
        } : null,
        previousResults: previous.map((row) => {
          const scores = (typeof row.scores === "string" ? JSON.parse(row.scores) : row.scores) as (number | null)[];
          const points = scorePoints(scores);
          return { attemptNo: Number(row.attempt_no), points, total: maximum, passed: points * 100 >= quiz.passPercent * maximum };
        }),
        canStart: canStart(), serverTime: Date.now(),
      };
      return quizResponse(payload);
    });
  } catch (error) {
    return quizFailure(error);
  }
}

